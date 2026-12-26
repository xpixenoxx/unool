import { Loader2 } from 'lucide-react';

export default function AdminTemplatesLoading() {
  return (
    <div className="flex items-center justify-center py-24 text-muted-foreground gap-2">
      <Loader2 className="h-5 w-5 animate-spin" />
      <span className="text-sm">Loading templates…</span>
    </div>
  );
}
