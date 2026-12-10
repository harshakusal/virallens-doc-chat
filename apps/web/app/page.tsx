'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { api } from '@/lib/api';

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    api('/auth/me')
      .then(() => router.replace('/chat'))
      .catch(() => router.replace('/signup'));
  }, [router]);
  return <div className="grid h-full place-items-center text-sm text-slate-400">Loading…</div>;
}
