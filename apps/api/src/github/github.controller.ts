import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { githubImportSchema, type GithubContributionsDto, type GithubImportInput, type GithubReposDto, type GithubSyncDto } from '@studio/contracts';
import { Scope } from '../auth/decorators.js';
import { AppException } from '../common/problem.filter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { assertRefs } from '../modules/crud.js';
import { WorkspaceMemberGuard } from '../workspaces/workspace-member.guard.js';
import { inScope, type WorkspaceScope } from '../workspaces/workspace-scope.js';
import { GithubContributionsService } from './github-contributions.service.js';
import { GithubReposService } from './github-repos.service.js';

/** Push nos últimos N dias → o projeto importado já entra "Em andamento". */
const ACTIVE_DAYS = 30;

/** GitHub: gráfico de contribuições (D-37) e importação de repositórios como projetos (D-39). */
@Controller('workspaces/:workspaceId/github')
@UseGuards(WorkspaceMemberGuard)
export class GithubController {
  constructor(
    private readonly github: GithubContributionsService,
    private readonly repos: GithubReposService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('contributions')
  contributions(@Query('months') months?: string): Promise<GithubContributionsDto> {
    const m = months === '3' ? 3 : months === '6' ? 6 : 12;
    return this.github.contributions(m);
  }

  /** Repositórios disponíveis, marcando os que já viraram projeto neste workspace. */
  @Get('repos')
  async list(@Scope() scope: WorkspaceScope, @Query('fresh') fresh?: string): Promise<GithubReposDto> {
    if (!this.repos.configured) return { configured: false, data: [] };
    const { repos, failedOrgs } = await this.repos.list(Date.now(), fresh === '1');
    const linked = await this.prisma.db.project.findMany({
      where: inScope(scope, { githubRepoId: { in: repos.map((r) => r.id) } }),
      select: { id: true, githubRepoId: true },
    });
    const byRepo = new Map(linked.map((p) => [p.githubRepoId, p.id]));
    return { configured: true, data: repos.map((r) => ({ ...r, projectId: byRepo.get(r.id) ?? null })), failedOrgs };
  }

  /**
   * Relê o GitHub e atualiza o vínculo dos projetos importados (nome do repositório, endereço, arquivado).
   * Nome, descrição e status do projeto são da usuária e nunca mudam aqui. Repositório que não veio na
   * lista (token sem acesso, organização fora do ar) mantém os dados que já tinha.
   */
  @Post('sync')
  @HttpCode(200)
  async sync(@Scope() scope: WorkspaceScope, @Query('fresh') fresh?: string): Promise<GithubSyncDto> {
    if (!this.repos.configured) return { configured: false, pushes: {}, newRepos: 0, failedOrgs: [] };
    const { repos, failedOrgs } = await this.repos.list(Date.now(), fresh === '1');
    const linked = await this.prisma.db.project.findMany({
      where: inScope(scope, { githubRepoId: { not: null } }),
      select: { id: true, githubRepoId: true, githubFullName: true, githubUrl: true, githubArchived: true, createdAt: true },
    });
    const byId = new Map(repos.map((r) => [r.id, r]));
    const pushes: Record<string, string> = {};
    for (const p of linked) {
      const r = byId.get(p.githubRepoId!);
      if (!r) continue;
      if (r.pushedAt) pushes[p.id] = r.pushedAt;
      // Só grava o que mudou: regravar mexeria no `updatedAt`, que ordena a lista de projetos.
      if (r.fullName === p.githubFullName && r.url === p.githubUrl && r.archived === p.githubArchived) continue;
      await this.prisma.db.project.updateMany({ where: inScope(scope, { id: p.id }), data: { githubFullName: r.fullName, githubUrl: r.url, githubArchived: r.archived } });
    }
    const linkedIds = new Set(linked.map((p) => p.githubRepoId));
    const lastImport = Math.max(0, ...linked.map((p) => p.createdAt.getTime()));
    const newRepos = lastImport === 0 ? 0 : repos.filter((r) => !r.archived && !linkedIds.has(r.id) && Date.parse(r.createdAt) > lastImport).length;
    return { configured: true, pushes, newRepos, failedOrgs };
  }

  /**
   * Cria um projeto por repositório escolhido. Os dados vêm do GitHub (não do navegador).
   * Organização → sempre "Trabalho profissional"; arquivado no GitHub → status Arquivado;
   * push recente → Em andamento (só o status inicial; o progresso continua vindo das tarefas).
   * Repositório já importado é ignorado (sem duplicar).
   */
  @Post('import')
  async import(@Scope() scope: WorkspaceScope, @Body(new ZodPipe(githubImportSchema)) body: GithubImportInput): Promise<{ created: number; skipped: number }> {
    if (!this.repos.configured) throw new AppException(503, 'GITHUB_NOT_CONFIGURED', 'O GitHub ainda não está conectado neste servidor.');
    const { repos } = await this.repos.list();
    const byId = new Map(repos.map((r) => [r.id, r]));
    const items = [...new Map(body.items.map((i) => [i.repoId, i])).values()];
    for (const it of items) {
      if (!byId.has(it.repoId)) throw new AppException(422, 'GITHUB_REPO_NOT_FOUND', 'Um dos repositórios não foi encontrado no seu GitHub. Atualize a lista e tente de novo.');
      if (it.clientId) await assertRefs(this.prisma, scope, { clientId: it.clientId }, { clientId: 'client' });
    }
    // Status inicial (editável depois): arquivado → Arquivado; push nos últimos 30 dias → Em andamento.
    const recent = Date.now() - ACTIVE_DAYS * 86_400_000;
    const initialStatus = (r: { archived: boolean; pushedAt: string | null }) =>
      r.archived ? ('ARCHIVED' as const) : r.pushedAt && Date.parse(r.pushedAt) >= recent ? ('IN_PROGRESS' as const) : ('PLANNING' as const);
    const data = items.map((it) => {
      const r = byId.get(it.repoId)!;
      return {
        workspaceId: scope.workspaceId,
        name: r.name.slice(0, 160),
        description: r.description,
        category: r.org ? ('PROFESSIONAL_WORK' as const) : it.category,
        clientId: it.clientId ?? null,
        status: initialStatus(r),
        githubRepoId: r.id,
        githubFullName: r.fullName,
        githubUrl: r.url,
        githubOrg: r.org,
        githubArchived: r.archived,
      };
    });
    // skipDuplicates + índice único (workspace, repositório): duas importações ao mesmo tempo não duplicam.
    const { count } = await this.prisma.db.project.createMany({ data, skipDuplicates: true });
    return { created: count, skipped: items.length - count };
  }
}
