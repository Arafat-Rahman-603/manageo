import type { NextRequest } from "next/server";
import { proxyToRustBackend } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return proxyToRustBackend(req);
}
export async function OPTIONS(req: NextRequest) {
  return proxyToRustBackend(req);
}
