import type { NoteDto } from "@studio/contracts";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Notas from "./tela";

const note = { id: "n1", title: "t", content: "c", version: 1, pinned: false, archivedAt: null, projectId: null, ideaId: null, createdAt: "2026-11-11T10:00:00Z", updatedAt: "2026-11-11T10:00:00Z" } as NoteDto;
const DRAFT = "nota-rascunho:n1";
type Body = { title?: string; content?: string; pinned?: boolean; version?: number };
const server = vi.hoisted(() => ({ sent: [] as { body: unknown; reply: (v: unknown) => void }[] }));

vi.mock("@/lib/session", () => ({ useSession: () => ({ ws: (p: string) => p }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => () => undefined }));
vi.mock("@/lib/query", () => ({ useQueryParam: () => "n1" }));
vi.mock("@/lib/use-data", () => ({
  useList: (p: string) => ({ items: p.startsWith("/notes") ? [note] : [], data: {}, loading: false, error: null, reload: async () => undefined, setData: () => undefined }),
  useData: () => ({}),
}));
vi.mock("@/lib/api", () => ({
  ApiError: class extends Error {},
  errorMessage: String,
  api: (_path: string, o: { body: unknown }) => new Promise((reply) => server.sent.push({ body: o.body, reply })),
}));

const bodies = () => server.sent.map((s) => s.body as Body);
const reply = (i: number, version: number) => act(async () => server.sent[i]!.reply({ ...note, version }));
const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const type = (text: string) => fireEvent.change(screen.getByLabelText("Conteúdo da nota"), { target: { value: text } });
const status = () => screen.getAllByRole("status")[0]!.textContent;
const leaving = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("salvamento automático da nota", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    server.sent.length = 0;
    localStorage.clear();
  });
  afterEach(() => vi.useRealTimers());

  it("com rede lenta, espera o salvamento anterior e usa a versão nova (sem conflito falso)", async () => {
    render(<Notas />);
    type("um");
    await wait(800);
    type("um dois");
    await wait(800);
    expect(bodies()).toEqual([{ title: "t", content: "um", version: 1 }]);
    await reply(0, 2);
    expect(bodies()[1]).toEqual({ title: "t", content: "um dois", version: 2 });
    await reply(1, 3);
    expect(status()).toBe("Salvo");
    expect(localStorage.getItem(DRAFT)).toBeNull();
  });

  it("texto digitado durante o salvamento continua pendente e com rascunho", async () => {
    render(<Notas />);
    type("um");
    await wait(800);
    type("um dois");
    await reply(0, 2);
    expect(status()).toBe("Alterações não salvas");
    expect(localStorage.getItem(DRAFT)).toContain("um dois");
  });

  it("fixar a nota não descarta o texto ainda não salvo", async () => {
    render(<Notas />);
    type("um");
    fireEvent.click(screen.getByRole("button", { name: "Fixar no topo" }));
    await wait(0);
    await reply(0, 2);
    expect(bodies()[0]).toEqual({ pinned: true, version: 1 });
    expect(status()).toBe("Alterações não salvas");
    expect(localStorage.getItem(DRAFT)).toContain("um");
  });

  it("sair da nota antes do tempo do autosave salva na hora", async () => {
    const { unmount } = render(<Notas />);
    type("quase perdi");
    unmount();
    await wait(0);
    expect(bodies()).toEqual([{ title: "t", content: "quase perdi", version: 1 }]);
  });

  it("só avisa ao fechar a página se houver texto não salvo", async () => {
    render(<Notas />);
    type("um");
    expect(leaving()).toBe(true);
    await wait(800);
    await reply(0, 2);
    expect(leaving()).toBe(false);
  });
});
