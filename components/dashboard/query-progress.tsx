import { LoaderCircle } from "lucide-react";
import { Card } from "@/components/ui/card";

export function QueryProgress({ slow }: { slow: boolean }) {
  return <Card className="mt-5 flex items-center gap-3 p-5" role="status" aria-live="polite" aria-label="Query progress">
    <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
    {slow ? "Still waiting for your analysis…" : "Analysing your question…"}
  </Card>;
}
