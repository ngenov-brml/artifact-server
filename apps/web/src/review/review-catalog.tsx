import {Popover} from "@base-ui/react/popover";
import {
  Cancel01Icon, Comment01Icon, FilterIcon, Globe02Icon,
  Search01Icon, SecurityLockIcon, Tick02Icon,
} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useContext, useLayoutEffect, useRef, useState} from "react";

import type {ArtifactDetails} from "@/api/client";
import {accessSettingLabel, formatTimestamp} from "@/lib/presentation";
import {moveResultFocus, SingleKeyShortcuts} from "./review-shortcuts.tsx";
import type {ArtifactCatalog} from "./use-artifact-catalog.ts";

const catalogDate = new Intl.DateTimeFormat(undefined, {day: "numeric", month: "short"});

export function CatalogBrowser({
  catalog, details, onSelect, onReveal, selectedArtifactId, versionCount,
}: {
  readonly catalog: ArtifactCatalog;
  readonly details: ArtifactDetails | null;
  readonly onSelect: (id: string, version: string) => void;
  readonly onReveal: () => void;
  readonly selectedArtifactId: string | null;
  readonly versionCount: number | null;
}) {
  const {items, query, searchInput, setQuery, constrained, loading, nextCursor, error, scrollTop} = catalog;
  const pinned = !constrained && details !== null && !items.some(({artifact}) => artifact.id === details.artifact.id);
  const list = useRef<HTMLDivElement>(null);
  const singleKeys = useContext(SingleKeyShortcuts);
  const previousSelection = useRef(selectedArtifactId);
  const [jump, setJump] = useState<"focus" | "open" | null>(null);
  const nextFocus = useRef<number | null>(null);
  const pagination = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (list.current !== null) list.current.scrollTop = scrollTop.current;
  }, [scrollTop]);
  useLayoutEffect(() => {
    if (previousSelection.current === selectedArtifactId) return;
    previousSelection.current = selectedArtifactId;
    const selected = list.current?.querySelector<HTMLButtonElement>('[data-result][aria-current="true"]');
    if (list.current?.contains(document.activeElement)) selected?.focus({preventScroll: true});
    selected?.scrollIntoView({block: "nearest"});
  }, [selectedArtifactId]);
  useLayoutEffect(() => {
    if (jump === null || loading) return;
    setJump(null);
    if (error !== null || document.activeElement !== searchInput.current) return;
    const first = items[0]?.artifact;
    if (first === undefined) return;
    if (jump === "focus") {
      list.current?.querySelector<HTMLButtonElement>("[data-result]")?.focus();
    } else {
      onSelect(first.id, first.currentVersionId);
      onReveal();
    }
  }, [error, items, jump, loading, onReveal, onSelect, searchInput]);
  useLayoutEffect(() => {
    if (loading || nextFocus.current === null) return;
    const first = nextFocus.current;
    nextFocus.current = null;
    if (error !== null) return;
    // When the last page consumes the button, keep keyboard users in the
    // results. Do not steal focus from somebody already back in the preview.
    if (document.activeElement !== document.body && document.activeElement !== pagination.current) return;
    const newRow = list.current?.querySelectorAll<HTMLButtonElement>("[data-result]").item(first);
    newRow?.focus({preventScroll: true});
    newRow?.scrollIntoView({block: "nearest"});
  }, [loading, error, items.length]);
  const more = nextCursor !== null;
  const firstLoad = loading && items.length === 0;
  const empty = !loading && error === null && items.length === 0;
  const reset = (): void => {
    catalog.clearSearchAndFilters();
    searchInput.current?.focus();
  };
  return (
    <>
      <div className="as-catalog__tools">
        <div className="as-search-group">
          <div className="as-search">
            <HugeiconsIcon aria-hidden="true" icon={Search01Icon} strokeWidth={1.8} />
            <input
              aria-description="Press Enter to open the first match or use the arrow keys to move through results."
              aria-keyshortcuts={singleKeys ? "/ Control+K Meta+K" : "Control+K Meta+K"}
              aria-label="Search artifacts"
              onBlur={() => setJump(null)}
              onChange={(event) => {
                setJump(null);
                setQuery(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.altKey || event.shiftKey) return;
                if (event.key.toLowerCase() === "k" && event.ctrlKey !== event.metaKey) {
                  event.preventDefault();
                  event.currentTarget.select();
                  return;
                }
                if (event.metaKey || event.ctrlKey) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setJump(null);
                  if (query === "") onReveal();
                  else setQuery("");
                  return;
                }
                if (event.key !== "Enter" && event.key !== "ArrowDown") return;
                event.preventDefault();
                catalog.flushSearch();
                setJump(event.key === "Enter" ? "open" : "focus");
              }}
              placeholder="Search artifacts…"
              ref={searchInput}
              type="search"
              value={query}
            />
            {query === "" ? null : (
              <button aria-label="Clear search" onClick={() => {
                setQuery("");
                searchInput.current?.focus();
              }} type="button">
                <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} strokeWidth={1.8} />
              </button>
            )}
          </div>
          <CatalogFilters catalog={catalog} />
        </div>
        <ActiveCriteria catalog={catalog} />
      </div>
      <div className="as-catalog-results">
        <div
          className="as-catalog__list"
          onKeyDown={(event) => moveResultFocus(event, "[data-result]", searchInput.current)}
          onScroll={(event) => { scrollTop.current = event.currentTarget.scrollTop; }}
          ref={list}
        >
          {firstLoad ? <InlineState description="Reading this project." title="Loading artifacts" /> : null}
          {pinned && !firstLoad ? (
            <>
              <p className="as-catalog-pinned">Open outside loaded results</p>
              <CatalogRow
                artifact={details.artifact}
                commentCount={null}
                onClick={onReveal}
                selected
                versionCount={versionCount}
              />
            </>
          ) : null}
          {empty && !pinned ? (
            constrained ? (
              <div className="as-catalog-empty">
                <InlineState
                  description={query.trim() === ""
                    ? "No artifacts match these filters."
                    : `No results for “${query.trim()}”.`}
                  title="No matching artifacts"
                />
                <button className="as-button" onClick={reset} type="button">Clear search and filters</button>
              </div>
            ) : (
              <InlineState description="Publish an artifact to see it here." title="No artifacts yet" />
            )
          ) : null}
          {items.map(({artifact, commentCount, versionCount: total}) => (
            <CatalogRow
              artifact={artifact}
              commentCount={commentCount}
              key={artifact.id}
              onClick={() => onSelect(artifact.id, artifact.currentVersionId)}
              selected={artifact.id === selectedArtifactId}
              versionCount={total}
            />
          ))}
        </div>
        <div className="as-catalog-pagination">
          {error === null ? null : (
            <p role="alert">
              <strong>{error.cursor === null ? "Catalog unavailable" : "Couldn’t load more"}</strong>
              {error.error.message}
            </p>
          )}
          <span role="status">
            {loading ? "Loading…" : more || error !== null
              ? `${items.length} loaded`
              : `${items.length} ${items.length === 1 ? "artifact" : "artifacts"}`}
            {!loading && error === null && !more ? <span className="as-visually-hidden"> · End of results</span> : null}
          </span>
          {!more && error === null ? null : (
            <button
              aria-disabled={loading}
              className="as-catalog__more"
              onClick={() => {
                if (loading) return;
                nextFocus.current = error?.cursor === null ? 0 : items.length;
                if (error === null) void catalog.loadMore();
                else void catalog.retry();
              }}
              ref={pagination}
              type="button"
            >
              {error === null ? "Load more" : "Retry"}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function ActiveCriteria({catalog}: {readonly catalog: ArtifactCatalog}) {
  const {commentFilter, tagFilters, sort, searchInput} = catalog;
  const criteria = [
    ...commentFilter === "all" ? [] : [{
      label: commentFilter === "with" ? "With comments" : "No comments",
      remove: () => catalog.setCommentFilter("all"),
    }],
    ...tagFilters.map((tag) => ({
      label: tag, tag: true,
      remove: () => catalog.setTagFilters(tagFilters.filter((item) => item !== tag)),
    })),
    ...sort === "newest" ? [] : [{label: "Most comments", remove: () => catalog.setSort("newest")}],
  ];
  if (criteria.length === 0) return null;
  return (
    <div aria-label="Active filters and sort" className="as-catalog-criteria" role="group">
      {criteria.map((criterion) => {
        const label = "tag" in criterion ? `tag ${criterion.label}` : criterion.label;
        return (
          <button
            aria-label={`Remove ${label}`}
            key={label}
            onClick={(event) => {
              const target = event.currentTarget.nextElementSibling ?? event.currentTarget.previousElementSibling;
              criterion.remove();
              if (target instanceof HTMLButtonElement) target.focus();
              else searchInput.current?.focus();
            }}
            type="button"
          >
            {criterion.label}
            <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} size={12} strokeWidth={2} />
          </button>
        );
      })}
    </div>
  );
}

function CatalogRow({
  artifact, commentCount, selected, onClick, versionCount,
}: {
  readonly artifact: ArtifactDetails["artifact"];
  readonly commentCount: number | null;
  readonly onClick: () => void;
  readonly selected: boolean;
  readonly versionCount: number | null;
}) {
  const isPublic = artifact.accessSetting === "public_link";
  const access = accessSettingLabel(artifact.accessSetting);
  const versionLabel = versionCount === null
    ? "Version total unavailable"
    : `${versionCount} version${versionCount === 1 ? "" : "s"}`;
  const discussionLabel = commentCount === null
    ? "Comment total unavailable"
    : `${commentCount} comment${commentCount === 1 ? "" : "s"} across versions`;
  return (
    <button
      aria-current={selected ? "true" : undefined}
      aria-label={`${artifact.name} · ${access} · ${versionLabel} · ${discussionLabel}`}
      className="as-artifact-card"
      data-selected={selected}
      data-result={commentCount === null ? undefined : true}
      onClick={onClick}
      title={artifact.name}
      type="button"
    >
      <span className="as-artifact-card__title-row">
        <strong>{artifact.name}</strong>
        <span title={access}>
          <HugeiconsIcon aria-hidden="true" icon={isPublic ? Globe02Icon : SecurityLockIcon} size={15} strokeWidth={1.8} />
        </span>
      </span>
      <span className="as-artifact-card__meta">
        <span className="as-artifact-card__history">
          <time dateTime={artifact.createdAt} title={formatTimestamp(artifact.createdAt)}>
            {catalogDate.format(new Date(artifact.createdAt))}
          </time>
          {versionCount === null ? null : <><span aria-hidden="true">·</span><span>{versionLabel}</span></>}
        </span>
        {commentCount === 0 ? null : (
          <span className="as-artifact-card__counts" title={discussionLabel}>
            <HugeiconsIcon aria-hidden="true" icon={Comment01Icon} size={14} strokeWidth={1.8} />
            {commentCount ?? "–"}
          </span>
        )}
      </span>
    </button>
  );
}

function CatalogFilters({catalog}: {readonly catalog: ArtifactCatalog}) {
  const {commentFilter, knownTags, tagFilters, setTagFilters, setCommentFilter, sort, setSort} = catalog;
  const activeFilterCount = Number(commentFilter !== "all") + tagFilters.length;
  const tags = [...new Set([...knownTags, ...tagFilters])].toSorted();
  const toggleTag = (tag: string): void => {
    setTagFilters(
      tagFilters.includes(tag)
        ? tagFilters.filter((selected) => selected !== tag)
        : [...tagFilters, tag].toSorted(),
    );
  };

  return (
    <Popover.Root>
      <Popover.Trigger
        render={(
          <button
            aria-label={`Filter artifacts. ${activeFilterCount === 0 ? "No filters applied" : `${activeFilterCount} applied`}.`}
            className="as-catalog-filter-trigger"
            title="Filter and sort artifacts"
            type="button"
          />
        )}
      >
        <HugeiconsIcon aria-hidden="true" icon={FilterIcon} strokeWidth={1.8} />
        {activeFilterCount === 0 ? null : (
          <span aria-hidden="true" className="as-catalog-filter-trigger__count">
            {activeFilterCount}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          align="end"
          className="as-catalog-filter-positioner"
          sideOffset={6}
        >
          <Popover.Popup aria-label="Filter artifacts" className="as-catalog-filter-popover">
            <label className="as-catalog-sort">
              Sort by
              <select
                aria-label="Sort artifacts"
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  if (value === "comments" || value === "newest") setSort(value);
                }}
                value={sort}
              >
                <option value="newest">Newest first</option>
                <option value="comments">Most comments</option>
              </select>
            </label>
            {activeFilterCount === 0 ? null : (
              <div className="as-catalog-filter-popover__actions">
                <button
                  className="as-catalog-filter-popover__clear"
                  onClick={catalog.clearFilters}
                  type="button"
                >
                  Clear filters
                </button>
              </div>
            )}
            <fieldset>
              <legend>Comments</legend>
              {([
                ["all", "All artifacts"],
                ["with", "With comments"],
                ["without", "No comments"],
              ] as const).map(([value, label]) => (
                <label className="as-catalog-filter-option" data-selected={commentFilter === value} key={value}>
                  <input
                    checked={commentFilter === value}
                    name="catalog-comment-filter"
                    onChange={() => setCommentFilter(value)}
                    type="radio"
                    value={value}
                  />
                  <span>{label}</span>
                  {commentFilter === value ? (
                    <HugeiconsIcon aria-hidden="true" icon={Tick02Icon} strokeWidth={2} />
                  ) : null}
                </label>
              ))}
            </fieldset>
            <fieldset>
              <legend>Tags · match any</legend>
              <button
                aria-pressed={tagFilters.length === 0}
                className="as-catalog-filter-option"
                data-selected={tagFilters.length === 0}
                onClick={() => setTagFilters([])}
                type="button"
              >
                <span>Any tag</span>
                {tagFilters.length === 0 ? (
                  <HugeiconsIcon aria-hidden="true" icon={Tick02Icon} strokeWidth={2} />
                ) : null}
              </button>
              {tags.length === 0 ? (
                <p className="as-catalog-filter-popover__empty">No tags in the loaded catalog.</p>
              ) : tags.map((tag) => (
                <label className="as-catalog-filter-option" data-selected={tagFilters.includes(tag)} key={tag}>
                  <input
                    checked={tagFilters.includes(tag)}
                    name="catalog-tag-filter"
                    onChange={() => toggleTag(tag)}
                    type="checkbox"
                    value={tag}
                  />
                  <span>{tag}</span>
                  {tagFilters.includes(tag) ? (
                    <HugeiconsIcon aria-hidden="true" icon={Tick02Icon} strokeWidth={2} />
                  ) : null}
                </label>
              ))}
            </fieldset>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function InlineState({
  description,
  title,
  tone = "neutral",
}: {
  readonly description: string;
  readonly title: string;
  readonly tone?: "error" | "neutral";
}) {
  return (
    <div className="as-inline-state" data-tone={tone} role="status">
      <strong>{title}</strong>
      <p>{description}</p>
    </div>
  );
}
