'use client';

import { useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { CloudOff, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

const titles: Record<string, string> = {
  '/employees': 'Unable to load employees',
  '/payroll': 'Unable to load payroll',
};

export function LoadFailure({ title, message }: { title?: string; message?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [retrying, startTransition] = useTransition();

  return (
    <div className="flex flex-col items-center px-4 py-8 text-center sm:py-14">
      <div className="mb-4 grid size-12 place-items-center rounded-xl bg-brand-mint/25 text-brand-teal">
        <CloudOff aria-hidden="true" className="size-6" />
      </div>
      <div role="alert">
        <h2 className="text-lg font-semibold text-brand-deep">
          {title ?? titles[pathname] ?? 'Unable to load your workspace'}
        </h2>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">{message ?? 'Check your connection or try again in a moment.'}</p>
      </div>
      <Button
        type="button"
        size="lg"
        disabled={retrying}
        aria-busy={retrying}
        onClick={() => startTransition(() => router.refresh())}
        className="mt-5 min-w-28 cursor-pointer rounded-lg bg-brand-teal font-semibold text-white hover:bg-brand-deep"
      >
        <RefreshCw aria-hidden="true" className={retrying ? 'motion-safe:animate-spin' : undefined} />
        {retrying ? 'Retrying…' : 'Retry'}
      </Button>
    </div>
  );
}
