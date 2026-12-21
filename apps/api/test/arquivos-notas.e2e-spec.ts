import { Readable } from 'node:stream';
import { PrismaService } from '../src/database/prisma.service.js';
import { StorageService } from '../src/storage/storage.service.js';
import { Browser, createTestApp, type TestApp } from './helpers/app.js';

/** API real com banco e armazenamento falsos: o alvo é o transporte (limite do corpo e envio do arquivo). */
describe('Corpo das notas e download de arquivos (sem banco)', () => {
  let t: TestApp;
  let browser: Browser;
  let objectBody: Readable;

  beforeAll(async () => {
    const session = { id: 's', userId: 'u', revokedAt: null, expiresAt: new Date(Date.now() + 3_600_000), lastSeenAt: new Date() };
    const db = {
      session: { findUnique: () => Promise.resolve(session) },
      workspaceMember: { findUnique: () => Promise.resolve({ role: 'OWNER' }) },
      note: { create: (a: { data: object }) => Promise.resolve({ id: 'n', ...a.data }) },
      storedFile: { findFirst: () => Promise.resolve({ id: 'f', name: 'arte.zip', mimeType: 'application/zip', size: 10, storageKey: 'k' }) },
    };
    const storage = { bucket: 'b', client: { send: () => Promise.resolve({ Body: objectBody }) } };
    t = await createTestApp({ DATABASE_URL: 'mysql://x:x@localhost:1/x' }, (m) =>
      m.overrideProvider(PrismaService).useValue({ db }).overrideProvider(StorageService).useValue(storage),
    );
    browser = new Browser(t.app);
    browser.setCookie('__Host-sid', 'token');
  });
  afterAll(() => t.close());

  it('aceita nota no tamanho máximo do contrato (1 milhão de caracteres, com acentos)', async () => {
    const res = await browser.post('/api/workspaces/w/notes', { title: 'Longa', content: 'ã'.repeat(1_000_000) });
    expect(res.status).toBe(201);
  });

  it('nota acima do contrato é recusada com 422', async () => {
    const res = await browser.post('/api/workspaces/w/notes', { title: 'Longa demais', content: 'a'.repeat(1_000_001) });
    expect(res.status).toBe(422);
  });

  it('baixa o arquivo inteiro', async () => {
    objectBody = Readable.from([Buffer.from('01234'), Buffer.from('56789')]);
    const res = await browser.get('/api/workspaces/w/files/f/download');
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(Number(res.headers['content-length'])).toBe(10);
  });

  it('armazenamento cai no meio do download: a conexão é encerrada e a API continua de pé', async () => {
    let sent = false;
    objectBody = new Readable({
      read() {
        if (sent) setTimeout(() => this.destroy(new Error('armazenamento caiu')), 20);
        else this.push(Buffer.from('01234'));
        sent = true;
      },
    });
    await expect(browser.get('/api/workspaces/w/files/f/download')).rejects.toThrow();
    expect((await browser.get('/api/health')).status).toBe(200);
  });
});
