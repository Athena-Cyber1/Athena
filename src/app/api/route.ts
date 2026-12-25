import { NextResponse } from "next/server";
import { garderOrigine, reponseRefus } from "@/lib/secu";

export async function GET(req: Request) {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");
  return NextResponse.json({ ok: true, service: "athena-api" });
}