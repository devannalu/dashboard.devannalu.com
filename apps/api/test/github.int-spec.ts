import { GithubReposService, type RepoInfo } from '../src/github/github-repos.service.js';
import { createTestApp, createTwoWorkspaces, resetIdentity, type Tenant, type TestApp } from './helpers/app.js';

/** GitHub falso: a importação nunca sai para a internet nos testes. */
const RECENT = new Date(Date.now() - 2 * 86_400_000).toISOString();
const REPOS: RepoInfo[] = [
  { id: '101', name: 'studio-os', fullName: 'annalu/studio-os', description: 'Meu painel', url: 'https://github.com/annalu/studio-os', private: true, archived: false, org: null, pushedAt: RECENT, createdAt: '2024-01-01T10:00:00Z' },
  { id: '102', name: 'portfolio-2023', fullName: 'annalu/portfolio-2023', description: null, url: 'https://github.com/annalu/portfolio-2023', private: false, archived: true, org: null, pushedAt: '2023-05-01T10:00:00Z', createdAt: '2022-01-01T10:00:00Z' },
  { id: '201', name: 'api-pagamentos', fullName: 'florence/api-pagamentos', description: 'Pagamentos', url: 'https://github.com/florence/api-pagamentos', private: true, archived: false, org: 'florence', pushedAt: '2020-01-01T10:00:00Z', createdAt: '2019-01-01T10:00:00Z' },
];
let current: RepoInfo[] = REPOS;
const fake = { configured: true, list: () => Promise.resolve({ repos: current, failedOrgs: [] }) };

describe('Importação de repositórios do GitHub (D-39, MySQL real)', () => {
  let t: TestApp;
  let a: Tenant;
  let b: Tenant;
  const ws = (x: Tenant, path: string) => `/api/workspaces/${x.workspaceId}${path}`;

  beforeAll(async () => {
    t = await createTestApp({}, (m) => m.overrideProvider(GithubReposService).useValue(fake));
    await resetIdentity(t.prisma);
  });
  beforeEach(async () => {
    current = REPOS;
    ({ a, b } = await createTwoWorkspaces(t));
  });
  afterAll(async () => {
    await resetIdentity(t.prisma);
    await t.close();
  });

  it('lista os repositórios e marca os já importados só no próprio workspace', async () => {
    const list = await a.browser.get(ws(a, '/github/repos'));
    expect(list.status).toBe(200);
    expect(list.body.configured).toBe(true);
    expect(list.body.data.map((r: { id: string; projectId: string | null }) => [r.id, r.projectId])).toEqual([['101', null], ['102', null], ['201', null]]);

    await a.browser.post(ws(a, '/github/import'), { items: [{ repoId: '101', category: 'OWNED_PRODUCT' }] });
    const afterA = (await a.browser.get(ws(a, '/github/repos'))).body.data;
    expect(afterA.find((r: { id: string }) => r.id === '101').projectId).toEqual(expect.any(String));
    const forB = (await b.browser.get(ws(b, '/github/repos'))).body.data;
    expect(forB.find((r: { id: string }) => r.id === '101').projectId).toBeNull();
  });

  it('organização vira Trabalho profissional; push recente → Em andamento; antigo → Planejamento; arquivado → Arquivado; sem duplicar', async () => {
    const res = await a.browser.post(ws(a, '/github/import'), {
      items: [
        { repoId: '101', category: 'PERSONAL' },
        { repoId: '102', category: 'PERSONAL' },
        { repoId: '201', category: 'PERSONAL' }, // tentativa de mudar a categoria da organização
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ created: 3, skipped: 0 });

    const projects = (await a.browser.get(ws(a, '/projects'))).body.data as Record<string, unknown>[];
    const byRepo = Object.fromEntries(projects.map((p) => [p.githubRepoId, p]));
    expect(byRepo['101']).toMatchObject({ name: 'studio-os', category: 'PERSONAL', status: 'IN_PROGRESS', githubOrg: null, githubArchived: false, githubUrl: 'https://github.com/annalu/studio-os' });
    expect(byRepo['102']).toMatchObject({ status: 'ARCHIVED', githubArchived: true });
    expect(byRepo['201']).toMatchObject({ category: 'PROFESSIONAL_WORK', githubOrg: 'florence', status: 'PLANNING' });

    const again = await a.browser.post(ws(a, '/github/import'), { items: [{ repoId: '101', category: 'PERSONAL' }] });
    expect(again.body).toEqual({ created: 0, skipped: 1 });
    expect((await a.browser.get(ws(a, '/projects'))).body.data).toHaveLength(3);
  });

  it('cliente de outro workspace e repositório inexistente são recusados', async () => {
    const clientB = (await b.browser.post(ws(b, '/clients'), { name: 'Cliente de B' })).body.id as string;
    const cross = await a.browser.post(ws(a, '/github/import'), { items: [{ repoId: '101', category: 'CLIENT', clientId: clientB }] });
    expect(cross.status).toBe(422);
    const missing = await a.browser.post(ws(a, '/github/import'), { items: [{ repoId: '999', category: 'PERSONAL' }] });
    expect(missing.status).toBe(422);
    expect((await a.browser.get(ws(a, '/projects'))).body.data).toHaveLength(0);
  });

  it('A não lista nem importa pelo workspace de B', async () => {
    expect((await a.browser.get(ws(b, '/github/repos'))).status).toBe(404);
    expect((await a.browser.post(ws(b, '/github/import'), { items: [{ repoId: '101', category: 'PERSONAL' }] })).status).toBe(404);
  });

  it('sincronizar atualiza nome, endereço e arquivado, sem mexer no que é da usuária', async () => {
    await a.browser.post(ws(a, '/github/import'), { items: [{ repoId: '101', category: 'PERSONAL' }, { repoId: '201', category: 'PERSONAL' }] });
    await b.browser.post(ws(b, '/github/import'), { items: [{ repoId: '101', category: 'PERSONAL' }] });
    const before = (await a.browser.get(ws(a, '/projects'))).body.data as Record<string, unknown>[];
    const p101 = before.find((p) => p.githubRepoId === '101')!;
    const p201 = before.find((p) => p.githubRepoId === '201')!;
    await a.browser.patch(ws(a, `/projects/${p101.id as string}`), { name: 'Meu nome', description: 'Minha descrição' });

    current = [
      { ...REPOS[0]!, name: 'studio', fullName: 'annalu/studio', url: 'https://github.com/annalu/studio', description: 'Outra', archived: true, pushedAt: '2026-12-21T10:00:00Z' },
      REPOS[2]!,
      { ...REPOS[1]!, id: '301', archived: false, createdAt: '2999-01-01T00:00:00Z' },
    ];
    const res = await a.browser.post(ws(a, '/github/sync'));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ configured: true, newRepos: 1, failedOrgs: [] });
    expect(res.body.pushes[p101.id as string]).toBe('2026-12-21T10:00:00Z');

    const after = (await a.browser.get(ws(a, '/projects'))).body.data as Record<string, unknown>[];
    expect(after.find((p) => p.id === p101.id)).toMatchObject({
      name: 'Meu nome', description: 'Minha descrição', status: 'IN_PROGRESS',
      githubFullName: 'annalu/studio', githubUrl: 'https://github.com/annalu/studio', githubArchived: true,
    });
    // Sem mudança no GitHub, o projeto não é regravado (updatedAt ordena a lista).
    expect(after.find((p) => p.id === p201.id)!.updatedAt).toBe(p201.updatedAt);
    // O projeto de B com o mesmo repositório não muda.
    expect((await b.browser.get(ws(b, '/projects'))).body.data[0].githubFullName).toBe('annalu/studio-os');
  });

  it('repositório fora da lista (token sem acesso) mantém os dados; A não sincroniza B', async () => {
    await a.browser.post(ws(a, '/github/import'), { items: [{ repoId: '101', category: 'PERSONAL' }] });
    current = [];
    expect((await a.browser.post(ws(a, '/github/sync'))).body).toEqual({ configured: true, pushes: {}, newRepos: 0, failedOrgs: [] });
    expect((await a.browser.get(ws(a, '/projects'))).body.data[0].githubFullName).toBe('annalu/studio-os');
    expect((await a.browser.post(ws(b, '/github/sync'))).status).toBe(404);
  });
});
