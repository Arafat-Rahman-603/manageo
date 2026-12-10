import type { NextRequest } from "next/server";
import { proxyToRustBackend } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return proxyToRustBackend(req, "/api/auth/register/send-otp");
}
