import { Suspense } from "react";
import { DashboardClient } from "@/components/dashboard-client";

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-6xl px-4 py-12 font-mono text-sm text-muted">
          Loading ReviewPilot dashboard...
        </div>
      }
    >
      <DashboardClient />
    </Suspense>
  );
}
