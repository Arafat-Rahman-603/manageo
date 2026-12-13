interface DocumentPiPApi {
  requestWindow: (opts?: { width?: number; height?: number }) => Promise<Window>;
}

/**
 * Opens Manageo Quick Messenger in an always-on-top Document Picture-in-Picture window
 * (Chrome/Edge desktop), falling back to a compact browser popup window.
 */
export async function openFloatingChatPopout(
  conversationId?: string | null
): Promise<"pip" | "popup" | "blocked"> {
  if (typeof window === "undefined") return "blocked";
  const targetPath = conversationId
    ? `/dashboard/messages?mini=1&chat=${encodeURIComponent(conversationId)}`
    : "/dashboard/messages?mini=1";

  const pip = (window as { documentPictureInPicture?: DocumentPiPApi })
    .documentPictureInPicture;

  if (pip && typeof pip.requestWindow === "function") {
    try {
      const pipWin = await pip.requestWindow({ width: 390, height: 580 });
      pipWin.document.title = "Manageo Floating Chat";
      pipWin.document.body.style.margin = "0";
      pipWin.document.body.style.padding = "0";
      pipWin.document.body.style.background = "#0a0e1a";
      pipWin.document.body.style.overflow = "hidden";
      pipWin.document.body.style.height = "100vh";
      pipWin.document.body.style.width = "100vw";

      const iframe = pipWin.document.createElement("iframe");
      iframe.src = new URL(targetPath, window.location.origin).href;
      iframe.style.border = "none";
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      iframe.setAttribute("allow", "microphone; camera; display-capture; autoplay");
      pipWin.document.body.innerHTML = "";
      pipWin.document.body.appendChild(iframe);
      return "pip";
    } catch {
      // Fallback to standard popup window below
    }
  }

  const popup = window.open(
    targetPath,
    "manageo-floating-chat",
    "popup=yes,width=390,height=600,resizable=yes,scrollbars=yes"
  );
  return popup ? "popup" : "blocked";
}
