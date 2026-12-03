// App.tsx is the web UI: it shows the list view or the save page, from the
// route that lodge's shell and the app keep.

import { type Lodge, splitRoute } from "@frostyard/lodge-client";
import { useSyncExternalStore } from "react";
import type { MarksAPI } from "./api";
import { ExtensionDownloads } from "./ExtensionDownloads";
import { ListView } from "./ListView";
import { parseRoute } from "./route";
import { SavePage } from "./SavePage";

/** useRoute follows lodge's history: the app's push and the shell's navigate. */
function useRoute(lodge: Lodge): string {
  return useSyncExternalStore(
    (onChange) => lodge.history.listen(() => onChange()),
    () => lodge.history.location.pathname + lodge.history.location.search,
  );
}

/** App is the app's page: the bookmarks of a folder, or the save page of 1 URL. */
export function App({ lodge, api }: { lodge: Lodge; api: MarksAPI }) {
  const route = useRoute(lodge);
  const { pathname, search } = splitRoute(route);
  const view = parseRoute(pathname, search);
  // 1 bounded column: the route takes the space that is left, and the download
  // row keeps its own. Lodge's frame is full-height and overflow-hidden, so a
  // route that fills the height first would clip the row.
  const page =
    view.kind === "save" ? (
      <SavePage key={route} lodge={lodge} api={api} url={view.url} title={view.title} />
    ) : (
      <ListView lodge={lodge} api={api} folder={view.folder} query={view.query} />
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">{page}</div>
      <ExtensionDownloads />
    </div>
  );
}
