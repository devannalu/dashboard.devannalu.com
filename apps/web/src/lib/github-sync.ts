"use client";

import type { GithubSyncDto } from "@studio/contracts";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "./api";
import { useSession } from "./session";

/**
 * Sincroniza os projetos importados com o GitHub ao abrir a tela e quando pedido.
 * O aviso `dados-alterados` do cliente da API recarrega a lista sozinho depois.
 */
export function useGithubSync() {
  const { workspaceId } = useSession();
  const [data, setData] = useState<GithubSyncDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  /** `fresh` ignora o cache de 5 minutos da API. */
  const request = useCallback(
    (fresh: boolean) =>
      api<GithubSyncDto>(`/api/workspaces/${workspaceId}/github/sync${fresh ? "?fresh=1" : ""}`, { method: "POST" }).then(
        (r) => {
          setData(r);
          setError(null);
        },
        (e: unknown) => setError(errorMessage(e)),
      ),
    [workspaceId],
  );

  const sync = useCallback(
    async (fresh = false) => {
      setSyncing(true);
      await request(fresh);
      setSyncing(false);
    },
    [request],
  );

  useEffect(() => {
    void request(false);
  }, [request]);

  return { data, error, syncing, sync };
}
