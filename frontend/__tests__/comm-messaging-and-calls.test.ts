import React from "react";
import { renderToString } from "react-dom/server";
import { resolveUserAvatarUrl } from "@/lib/comm/avatars";

jest.mock("next-auth", () => ({
  getServerSession: jest.fn(),
}));

jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
}));

import { CommProvider } from "@/context/CommContext";
import { CommAvatar } from "@/components/comm/CommAvatar";
import { GlobalCallLayer } from "@/components/comm/GlobalCallLayer";
import { MessengerWorkspace } from "@/components/comm/MessengerWorkspace";
import { MeetLobbyClient } from "@/components/comm/MeetLobbyClient";
import { AiIncidentWatchdogCard } from "@/components/admin/AiIncidentWatchdogCard";

describe("Comm UI Components SSR & Avatar Resolution", () => {
  it("verifies next-auth/react SessionProvider export and renders CommProvider, GlobalCallLayer, MessengerWorkspace & MeetLobbyClient via SSR", () => {
    const nextAuthReact = jest.requireActual("next-auth/react") as {
      SessionProvider?: unknown;
    };
    expect(typeof nextAuthReact.SessionProvider).toBe("function");

    const currentUser = {
      id: "65f1a2b3c4d5e6f7a8b9c0d1",
      name: "Alice Rahman",
      email: "alice@example.com",
    };

    const workspaceHtml = renderToString(
      React.createElement(CommProvider, {
        currentUser,
        children: React.createElement(
          React.Fragment,
          null,
          React.createElement(MessengerWorkspace, { initialConversations: [] }),
          React.createElement(GlobalCallLayer)
        ),
      })
    );
    expect(workspaceHtml).toContain("Messages &amp; Meet");

    const lobbyHtml = renderToString(
      React.createElement(CommProvider, {
        currentUser,
        children: React.createElement(MeetLobbyClient, {
          roomCode: "abc-defg-hij",
          callId: "call-ssr-1",
          title: "SSR Verification Meet",
          defaultMode: "video",
          status: "active",
          activeParticipantCount: 1,
        }),
      })
    );
    expect(lobbyHtml).toContain("SSR Verification Meet");
    expect(lobbyHtml).toContain("Join Meeting Now");

    const avatarHtml = renderToString(
      React.createElement(CommAvatar, {
        name: "Alice Rahman",
        userId: currentUser.id,
        avatarUrl: "preset:aurora",
        online: true,
      })
    );
    expect(avatarHtml).toContain("<svg");
    expect(avatarHtml).toContain("bg-dev_coder");

    const watchdogHtml = renderToString(
      React.createElement(AiIncidentWatchdogCard, {
        users: [
          {
            _id: currentUser.id,
            name: currentUser.name,
            email: currentUser.email,
            isPlatformAdmin: true,
          },
        ],
      })
    );
    expect(watchdogHtml).toContain("AI System Incident Watchdog");

    expect(
      resolveUserAvatarUrl({
        id: currentUser.id,
        avatarPublicId: "manageo/avatars/alice",
      })
    ).toBe("/api/assets/manageo/avatars/alice?resourceType=image");
  });
});
