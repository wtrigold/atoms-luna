import { useEffect, useRef, useState } from 'react';
import { Globe, Copy, ExternalLink, Rocket, RefreshCw } from 'lucide-react';
import { api, publishedUrl } from '../api.ts';
import type { Project, VersionInfo } from '../../shared/types.ts';
import { Spinner, cn, useToast } from './ui.tsx';

export function PublishButton({ project, versions }: { project: Project; versions: VersionInfo[] }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const published = !!project.publishSlug;
  const url = project.publishSlug ? publishedUrl(project.publishSlug) : '';
  const pubVersion = versions.find((v) => v.id === project.publishedVersionId);
  const curVersion = versions.find((v) => v.id === project.currentVersionId);
  const outdated = published && project.publishedVersionId !== project.currentVersionId;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setPending(true);
    try {
      await fn();
      toast('success', ok);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        disabled={!project.currentVersionId}
        className={cn(
          'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:opacity-40',
          published ? 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'bg-zinc-900 text-white hover:bg-zinc-700',
        )}
      >
        {published ? <Globe className="size-3.5" /> : <Rocket className="size-3.5" />}
        {published ? '已发布' : '发布'}
        {outdated && <span className="size-1.5 rounded-full bg-amber-500" />}
      </button>
      {open && (
        <div className="absolute top-full right-0 z-40 mt-2 w-80 rounded-2xl border border-zinc-200 bg-white p-4 shadow-xl">
          {!published ? (
            <>
              <div className="text-sm font-semibold">发布你的应用</div>
              <p className="mt-1 text-xs text-zinc-500">
                生成一个稳定的公开链接，任何人无需登录即可使用。将发布当前版本（Version {curVersion?.number}），之后的修改需要手动更新。
              </p>
              <button
                onClick={() => run(() => api.publish(project.id), '发布成功')}
                disabled={pending}
                className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-900 py-2 text-sm font-medium text-white hover:bg-zinc-700"
              >
                {pending ? <Spinner className="size-3.5" /> : <Rocket className="size-3.5" />} 立即发布
              </button>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 text-sm font-semibold">
                <span className="size-2 rounded-full bg-emerald-500" /> 已上线 · Version {pubVersion?.number}
              </div>
              <div className="mt-3 flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 pl-2.5">
                <input readOnly value={url} className="min-w-0 flex-1 bg-transparent font-mono text-xs text-zinc-700 outline-none" onFocus={(e) => e.target.select()} />
                <button
                  onClick={() => navigator.clipboard.writeText(url).then(() => toast('success', '链接已复制'))}
                  className="rounded-md p-1.5 text-zinc-500 hover:bg-white"
                  title="复制链接"
                  aria-label="复制链接"
                >
                  <Copy className="size-3.5" />
                </button>
                <a href={url} target="_blank" rel="noreferrer" className="rounded-md p-1.5 text-zinc-500 hover:bg-white" title="打开" aria-label="打开发布的应用">
                  <ExternalLink className="size-3.5" />
                </a>
              </div>
              {outdated && (
                <button
                  onClick={() => run(() => api.publish(project.id), `已更新到 Version ${curVersion?.number}`)}
                  disabled={pending}
                  className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-900 py-2 text-sm font-medium text-white hover:bg-zinc-700"
                >
                  {pending ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" />} 更新到最新版本（V{curVersion?.number}）
                </button>
              )}
              <p className="mt-3 text-[11px] text-zinc-400">访客在已发布应用中产生的数据会单独保存在云端，与预览数据互不影响。</p>
              <button
                onClick={() => run(() => api.unpublish(project.id), '已取消发布')}
                disabled={pending}
                className="mt-2 text-xs text-zinc-500 underline-offset-2 hover:text-rose-600 hover:underline"
              >
                取消发布
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
