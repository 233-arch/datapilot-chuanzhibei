"use client";
import { useEffect, useRef, useState } from "react";
import { pageFromState, parseWorkspacePage, tourFromHash, type Tour, stateFromPage, workspacePages, type WorkspaceTab, type WorkspaceView } from "@/lib/workspace-navigation";

/** URL fragments keep one shared data workspace mounted; history contains page IDs only. */
export function useWorkspaceNavigation(ready: boolean, view: WorkspaceView, tab: WorkspaceTab, setView: (view: WorkspaceView) => void, setTab: (tab: WorkspaceTab) => void) {
  const initialized = useRef(false);
  const previous = useRef("");
  const incoming = useRef<string | null>(null);
  const page = pageFromState(view, tab);
  const [tour, setTour] = useState<Tour | null>(null);
  const current = useRef(page);
  current.current = page;
  useEffect(() => {
    if (!ready) return;
    const restore = () => {
      const requested = window.location.hash;
      const target = parseWorkspacePage(requested) || "overview";
      const hash = `#/${target}`;
      const demo = tourFromHash(requested);
      setTour(demo);
      if (!demo && requested !== hash) window.history.replaceState(null, "", hash);
      previous.current = hash;
      if (demo) window.scrollTo({ top: 0, behavior: "instant" });
      if (target === current.current) return;
      incoming.current = hash;
      const state = stateFromPage(target);
      setView(state.view);
      if (state.tab) setTab(state.tab);
    };
    window.addEventListener("popstate", restore);
    window.addEventListener("hashchange", restore);
    return () => { window.removeEventListener("popstate", restore); window.removeEventListener("hashchange", restore); };
  }, [ready, setView, setTab]);
  useEffect(() => {
    if (!ready) return;
    const hash = `#/${page}`;
    if (!initialized.current) {
      initialized.current = true;
      const requested = window.location.hash;
      const target = parseWorkspacePage(requested) || (requested ? "overview" : null);
      const demo = tourFromHash(requested);
      setTour(demo);
      if (target && target !== page) {
        incoming.current = `#/${target}`;
        const state = stateFromPage(target);
        setView(state.view); if (state.tab) setTab(state.tab);
        return;
      }
      if (!demo) window.history.replaceState(null, "", hash);
      previous.current = hash;
      return;
    }
    if (incoming.current) {
      if (incoming.current !== hash) return;
      incoming.current = null;
    } else if (previous.current !== hash) {
      window.history.pushState(null, "", hash);
      setTour(null);
    }
    if (previous.current !== hash || window.location.hash === hash) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
    previous.current = hash;
  }, [ready, page, setView, setTab]);
  const currentTour = page === "reconcile" && tour === "receipt" ? tour
    : page === "intelligence" && tour !== "receipt" ? tour : null;
  const tourTitle = currentTour && { receipt: "校园报销核验", analysis: "经营变化分析", policy: "报销制度对比" }[currentTour];
  useEffect(() => {
    if (!ready) return;
    const title = tourTitle || workspacePages.find(item => item.id === page)!.title;
    document.title = `${title} · 数问 DataPilot`;
    const frame = requestAnimationFrame(() => document.getElementById("workspace-page-title")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [ready, page, tourTitle]);
  return { page, tourTitle, receiptDemo: currentTour === "receipt", analysisTour: currentTour === "receipt" ? null : currentTour };
}
