import { expect, it, vi } from "vitest";

import { queryKeys } from "./finance";
import { createFinanceQueryClient } from "./queryClient";

it.each([queryKeys.domain, queryKeys.settings, queryKeys.startup])(
  "blocks local commands during a failed background read of %s until the prerequisite recovers",
  async (key) => {
    const client = createFinanceQueryClient();
    const queryKey = [key];
    client.setQueryData(queryKey, { ready: true });
    await expect(client.fetchQuery({
      queryKey, staleTime: 0, queryFn: () => Promise.reject(new Error("unavailable")),
    })).rejects.toThrow("unavailable");
    const write = vi.fn(async () => "saved");
    const submit = () => client.getMutationCache().build(client, { mutationFn: write }).execute(undefined);
    await expect(submit()).rejects.toMatchObject({ error_code: "FINANCE_REFRESH_REQUIRED" });
    expect(write).not.toHaveBeenCalled();
    client.setQueryData(queryKey, { ready: true });
    await expect(submit()).resolves.toBe("saved");
    expect(write).toHaveBeenCalledOnce();
    client.clear();
  },
);
