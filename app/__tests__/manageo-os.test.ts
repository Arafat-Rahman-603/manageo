import {
  askSupportAgent,
  getFinanceOverview,
  getTasks,
  logout,
  registerAccount,
  setBaseUrl,
  switchWorkspace,
  unlockVault,
} from "../src/services/api";
import { getStitchPalette, STITCH_DARK, STITCH_LIGHT, type StitchPalette } from "../src/theme/stitch";
import {
  calculateNetWorth,
  calculateNewBalance,
  calculateTransfer,
  toCents,
  toDecimal,
} from "../src/utils/finance";

describe("Manageo OS Mobile Suite", () => {
  describe("1. Cent-precision finance utilities (app/src/utils/finance.ts)", () => {
    test("toCents and toDecimal eliminate IEEE 754 floating-point drift", () => {
      expect(toCents(0.1) + toCents(0.2)).toBe(30);
      expect(toDecimal(toCents(0.1) + toCents(0.2))).toBe(0.3);
      expect(toCents(19.99)).toBe(1999);
      expect(toDecimal(1999)).toBe(19.99);
    });

    test("calculateNewBalance handles income and expense with exact cent precision", () => {
      expect(calculateNewBalance(100.1, 0.2, "income")).toBe(100.3);
      expect(calculateNewBalance(100.3, 0.1, "expense")).toBe(100.2);
      expect(calculateNewBalance(19.99, 19.99, "expense")).toBe(0);
    });

    test("calculateTransfer moves exact cents between source and target accounts", () => {
      const result = calculateTransfer(500.55, 100.45, 250.1);
      expect(result.newSource).toBe(250.45);
      expect(result.newTarget).toBe(350.55);
      expect(result.newSource + result.newTarget).toBe(601);
    });

    test("calculateNetWorth sums assets minus liabilities in cents", () => {
      const net = calculateNetWorth([1000.1, 2500.2, 0.3], [450.15, 50.15]);
      expect(net).toBe(3000.3);
    });
  });

  describe("2. Stitch Light & Dark Palette Completeness", () => {
    test("STITCH_LIGHT and STITCH_DARK share identical complete non-empty tokens", () => {
      const lightKeys = Object.keys(STITCH_LIGHT).sort();
      const darkKeys = Object.keys(STITCH_DARK).sort();
      expect(lightKeys).toEqual(darkKeys);
      expect(STITCH_LIGHT.mode).toBe("light");
      expect(STITCH_DARK.mode).toBe("dark");
      expect(getStitchPalette("light")).toBe(STITCH_LIGHT);
      expect(getStitchPalette("dark")).toBe(STITCH_DARK);

      for (const key of lightKeys as Array<keyof StitchPalette>) {
        expect(typeof STITCH_LIGHT[key]).toBe("string");
        expect(STITCH_LIGHT[key].trim().length).toBeGreaterThan(0);
        expect(typeof STITCH_DARK[key]).toBe("string");
        expect(STITCH_DARK[key].trim().length).toBeGreaterThan(0);
      }
    });
  });

  describe("3. Extended Manageo OS API client endpoints", () => {
    const originalFetch = globalThis.fetch;
    let fetchMock: jest.Mock;

    beforeEach(async () => {
      await setBaseUrl("http://192.168.1.42:3000");
      await logout();
      fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({}),
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
    });

    afterEach(async () => {
      await logout();
      globalThis.fetch = originalFetch;
      jest.resetAllMocks();
    });

    test("getTasks calls GET /api/tasks with optional status and search query params", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            tasks: [{ _id: "t1", title: "Ship release", status: "todo", priority: "high" }],
          }),
      });

      const tasks = await getTasks({ status: "todo", search: "release" });
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe("Ship release");
      expect(fetchMock).toHaveBeenCalledWith(
        "http://192.168.1.42:3000/api/tasks?status=todo&search=release",
        expect.any(Object)
      );
    });

    test("getFinanceOverview aggregates accounts, transactions, investments, reminders, invoices, analytics", async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ accounts: [{ _id: "a1", name: "Checking", type: "bank", balance: 1200 }] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ transactions: [{ _id: "tx1", type: "income", amount: 500, date: "2026-12-10" }] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ investments: [] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ reminders: [] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ invoices: [] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ monthlyExpense: 250 }),
        });

      const overview = await getFinanceOverview();
      expect(overview.accounts).toHaveLength(1);
      expect(overview.transactions).toHaveLength(1);
      expect(overview.analytics.monthlyExpense).toBe(250);
      expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
        "http://192.168.1.42:3000/api/finance/accounts",
        "http://192.168.1.42:3000/api/finance/transactions",
        "http://192.168.1.42:3000/api/finance/investments",
        "http://192.168.1.42:3000/api/finance/reminders",
        "http://192.168.1.42:3000/api/invoices",
        "http://192.168.1.42:3000/api/finance/analytics",
      ]);
    });

    test("unlockVault posts password to /api/vault/unlock", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true, vaultKey: "derived-key" }),
      });

      const res = await unlockVault("vault-secret");
      expect(res.success).toBe(true);
      expect(fetchMock).toHaveBeenCalledWith(
        "http://192.168.1.42:3000/api/vault/unlock",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ password: "vault-secret" }),
        })
      );
    });

    test("askSupportAgent posts message and history to /api/ai/support", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            reply: "Go to Workspaces to create a team.",
            escalate: false,
            suggestedLinks: [{ label: "Workspaces", href: "/workspaces" }],
          }),
      });

      const res = await askSupportAgent("How do I make a team?", [
        { role: "user", content: "Hi" },
      ]);
      expect(res.reply).toContain("Workspaces");
      expect(fetchMock).toHaveBeenCalledWith(
        "http://192.168.1.42:3000/api/ai/support",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            messages: [
              { role: "user", content: "Hi" },
              { role: "user", content: "How do I make a team?" },
            ],
            message: "How do I make a team?",
            history: [{ role: "user", content: "Hi" }],
          }),
        })
      );
    });

    test("registerAccount posts payload to /api/auth/register without Authorization header", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ success: true, user: { id: "u9", email: "new@manageo.app" } }),
      });

      const res = await registerAccount({
        name: "New User",
        email: "new@manageo.app",
        password: "password123",
        otp: "123456",
      });
      expect(res.success).toBe(true);
      expect(fetchMock).toHaveBeenCalledWith(
        "http://192.168.1.42:3000/api/auth/register",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            name: "New User",
            email: "new@manageo.app",
            password: "password123",
            otp: "123456",
          }),
        })
      );
      const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
    });

    test("switchWorkspace posts workspaceId to /api/workspaces/active and attaches X-Active-Workspace-Id header", async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ success: true }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ tasks: [] }),
        });

      await switchWorkspace("ws-team-42");
      await getTasks();

      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        "http://192.168.1.42:3000/api/workspaces/active",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ workspaceId: "ws-team-42" }),
        })
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        "http://192.168.1.42:3000/api/tasks",
        expect.objectContaining({
          headers: expect.objectContaining({
            "X-Active-Workspace-Id": "ws-team-42",
          }),
        })
      );
    });
  });
});
