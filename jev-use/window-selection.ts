type Window = { title?: string; app_name?: string; window_id?: number; minimized?: boolean; is_on_screen?: boolean; on_current_space?: boolean; space_ids?: number[] };

/** On a Mac a window can be open on another desktop, for example while the person works in a full-screen app. */
const open = (w: Window) => !w.minimized && (w.is_on_screen || (w.on_current_space === false && Boolean(w.title) && Boolean(w.space_ids?.length)));

/** One visible window, or the single minimized match to restore, or the reason no window can be chosen. */
export function selectWindow(windows: Window[], app: string, windowId?: number): { window?: Window; minimized?: Window; error?: string } {
  const matching = windows.filter(w => (windowId === undefined || w.window_id === windowId) &&
    [w.title, w.app_name].some(v => String(v).toLowerCase() === app.toLowerCase()));
  const visible = matching.filter(open);
  if (visible.length === 1) return { window: visible[0] };
  if (visible.length === 0 && matching.length === 1 && matching[0].minimized) return { minimized: matching[0] };
  return { error: 'Target must match exactly one visible window title or executable' };
}
