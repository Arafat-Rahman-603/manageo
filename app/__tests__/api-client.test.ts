import {
  callAction,
  clearChat,
  getAuthToken,
  getConversations,
  getIncidents,
  getMessages,
  login,
  logout,
  pinMessage,
  respondIncident,
  sendMessage,
  setBaseUrl,
  updateConversation,
} from "../src/services/api";

describe("Manageo mobile API client", () => {
  const originalFetch = globalThis.fetch;

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    await logout();
  });

  test("login stores JWT and attaches Bearer header on subsequent requests", async () => {
    await setBaseUrl("http://192.168.1.50:3000");

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            token: "jwt-token-123",
            user: { id: "u1", name: "Alex", email: "alex@manageo.app" },
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ conversations: [{ id: "c1", name: "General" }] }),
      });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const auth = await login("alex@manageo.app", "secret");
    expect(auth.token).toBe("jwt-token-123");
    expect(getAuthToken()).toBe("jwt-token-123");

    const convs = await getConversations();
    expect(convs).toHaveLength(1);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://192.168.1.50:3000/api/comm/conversations",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer jwt-token-123",
        }),
      })
    );
  });

  test("sends messages, updates conversation permissions, clears chat, and triggers call actions", async () => {
    await setBaseUrl("http://localhost:3000");

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, cleared: true, modifiedCount: 3 }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await sendMessage("conv-1", { content: "Hello team", replyToMessageId: "m0" });
    await updateConversation("conv-1", {
      groupPermissions: { sendMessages: "admins_only" },
    });
    const cleared = await clearChat("conv-1");
    await callAction("call-99", { action: "mute_all" });
    await respondIncident("inc-1", "resolve");

    expect(cleared.cleared).toBe(true);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "http://localhost:3000/api/comm/conversations/conv-1/messages",
      "http://localhost:3000/api/comm/conversations/conv-1",
      "http://localhost:3000/api/comm/conversations/conv-1/clear",
      "http://localhost:3000/api/comm/calls/call-99",
      "http://localhost:3000/api/incidents/inc-1",
    ]);
  });

  test("getIncidents filters open critical/high incidents and returns [] on 403", async () => {
    await setBaseUrl("http://localhost:3000");

    globalThis.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            incidents: [
              {
                _id: "i1",
                title: "DB Down",
                severity: "critical",
                source: "health_check",
                summary: "Mongo unreachable",
                status: "open",
              },
              {
                _id: "i2",
                title: "Minor Warning",
                severity: "warning",
                source: "health_check",
                summary: "Slow query",
                status: "open",
              },
            ],
          }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: async () => JSON.stringify({ error: "Forbidden" }),
      }) as unknown as typeof fetch;

    const list = await getIncidents();
    expect(list).toHaveLength(1);
    expect(list[0].incidentId).toBe("i1");

    const nonAdminList = await getIncidents();
    expect(nonAdminList).toEqual([]);
  });

  test("getMessages supports pinnedOnly=1 and pinMessage sends PATCH with { pinned }", async () => {
    await setBaseUrl("http://localhost:3000");

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ messages: [], hasMore: false, nextCursor: null }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ message: { id: "msg-1", pinnedAt: "2026-12-10T00:00:00Z" } }),
      });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await getMessages("conv-9", { pinnedOnly: true, limit: 30 });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://localhost:3000/api/comm/conversations/conv-9/messages?pinnedOnly=1&limit=30",
      expect.any(Object)
    );

    const pinRes = await pinMessage("conv-9", "msg-1", true);
    expect(pinRes.message.pinnedAt).toBe("2026-12-10T00:00:00Z");
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://localhost:3000/api/comm/conversations/conv-9/messages/msg-1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ pinned: true }),
      })
    );
  });
});
