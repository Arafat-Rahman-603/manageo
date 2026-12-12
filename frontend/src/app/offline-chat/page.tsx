import { OfflineChatWorkspace } from "@/components/offline/OfflineChatWorkspace";

export const metadata = {
  title: "Offline P2P Chat | Manageo",
  description:
    "Separate, end-to-end encrypted zero-server offline chat for local Wi-Fi, hotspot, and browser peers.",
};

export default function OfflineChatPage() {
  return <OfflineChatWorkspace />;
}
