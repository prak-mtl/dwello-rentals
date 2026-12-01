import * as React from 'react';

type Drawer = 'favourites' | 'messages' | null;
type ShellCtx = {
  drawer: Drawer;
  threadId: string | null;
  openFavourites: () => void;
  /** Opens the messages drawer, optionally straight into a thread (S07–S10). */
  openMessages: (threadId?: string | null) => void;
  setThreadId: (id: string | null) => void;
  closeDrawer: () => void;
  rolePickerOpen: boolean;
  setRolePickerOpen: (o: boolean) => void;
};
const Ctx = React.createContext<ShellCtx | null>(null);

export function ShellProvider({ children }: { children: React.ReactNode }) {
  const [drawer, setDrawer] = React.useState<Drawer>(null);
  const [threadId, setThreadId] = React.useState<string | null>(null);
  const [rolePickerOpen, setRolePickerOpen] = React.useState(false);
  const value: ShellCtx = {
    drawer, threadId, setThreadId, rolePickerOpen, setRolePickerOpen,
    openFavourites: () => setDrawer((d) => (d === 'favourites' ? null : 'favourites')),
    openMessages: (id) => { setThreadId(id ?? null); setDrawer('messages'); },
    closeDrawer: () => setDrawer(null),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useShell() {
  const v = React.useContext(Ctx);
  if (!v) throw new Error('useShell outside ShellProvider');
  return v;
}
