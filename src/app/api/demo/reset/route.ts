import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { IS_DEMO } from "@/lib/demo";
import { demoResetStatements } from "@/lib/demo-seed";

// Nightly reseed of the demo database, called by Vercel Cron (vercel.json),
// which sends `Authorization: Bearer $CRON_SECRET`. The cron is defined for
// every deployment of this repo, so on the real one this route must do
// nothing: it 404s unless DEMO_MODE is on.
export async function GET(request: NextRequest) {
  if (!IS_DEMO) {
    return new NextResponse(null, { status: 404 });
  }
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "UNAUTHORIZED" }, { status: 401 });
  }

  const statements = demoResetStatements();
  await getDb().batch(statements, "write");
  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true, statements: statements.length });
}
