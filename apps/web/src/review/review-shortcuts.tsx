import {Dialog} from "@base-ui/react/dialog";
import {Cancel01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {createContext, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent} from "react";

const storageKey = "artifact-review-single-key-shortcuts";

export const SingleKeyShortcuts = createContext(true);

/** Move focus within a result list. Enter remains the native button action. */
export function moveResultFocus(
  event: ReactKeyboardEvent<HTMLElement>,
  selector: string,
  search: HTMLInputElement | null = null,
): void {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Home" && event.key !== "End") return;
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey
    || event.metaKey || event.shiftKey) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(selector));
  const index = rows.findIndex((row) => row === event.target);
  if (index < 0) return;
  event.preventDefault();
  if (event.key === "ArrowUp" && index === 0) search?.focus();
  else if (event.key === "Home") rows.at(0)?.focus();
  else if (event.key === "End") rows.at(-1)?.focus();
  else rows[index + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
}

function reviewShortcutBlocked(event: KeyboardEvent, searchChord: boolean): boolean {
  if (
    event.defaultPrevented
    || event.isComposing
    || event.key === "Process"
    || event.altKey
    || (!searchChord && (event.ctrlKey || event.metaKey))
    || (event.shiftKey && event.key !== "?")
  ) {
    return true;
  }

  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest([
    event.key === "Escape" ? "input:not([type=search])" : "input",
    "textarea",
    "select",
    "audio",
    "video",
    ".as-image-viewport",
    "[role='textbox']",
    "[role='combobox']",
    "[contenteditable]:not([contenteditable='false'])",
    "[role='dialog']",
    "[role='listbox']",
    "[role='menu']",
    "[role='radiogroup']",
    "[role='slider']",
    ...(event.key.startsWith("Arrow") ? ["[role='tablist']", "[role='separator']"] : []),
  ].join(", "))) {
    return true;
  }

  return document.querySelector([
    ".as-catalog-filter-popover[data-open]",
    "[data-slot='popover-content'][data-open]",
    "[role='dialog'][data-open]",
    "[role='listbox'][data-open]",
    "[role='menu'][data-open]",
  ].join(", ")) !== null;
}

type Command = "catalog" | "close" | "comment" | "focus" | "inspector" | "mode" | "next" | "previous" | "search";

const commands = new Map<string, Command>([
  ["/", "search"], ["[", "catalog"], ["]", "inspector"], ["c", "comment"], ["f", "focus"],
  ["a", "mode"],
  ["j", "next"], ["arrowdown", "next"], ["k", "previous"], ["arrowup", "previous"],
]);

/** Native controls and the document in the isolated frame keep their own keys. */
export function useReviewShortcuts(onCommand: (command: Command) => void) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(storageKey) !== "off";
    } catch {
      return true;
    }
  });
  const [open, setOpen] = useState(false);
  const origin = useRef<HTMLElement | null>(null);
  const show = (trigger: Element | null = document.activeElement): void => {
    origin.current = trigger instanceof HTMLElement ? trigger : null;
    setOpen(true);
  };
  const handle = useEffectEvent((event: KeyboardEvent) => {
    const key = event.key.toLowerCase();
    const searchChord = key === "k" && event.ctrlKey !== event.metaKey;
    if (open || reviewShortcutBlocked(event, searchChord)) return;
    if (searchChord) {
      event.preventDefault();
      if (!event.repeat) onCommand("search");
      return;
    }
    if (key === "escape") {
      onCommand("close");
      return;
    }
    if (!enabled) return;
    if (key === "?") {
      event.preventDefault();
      show();
      return;
    }
    const command = commands.get(key);
    if (command === undefined) return;
    event.preventDefault();
    if (!event.repeat || command === "next" || command === "previous") onCommand(command);
  });
  useLayoutEffect(() => {
    const listener = (event: KeyboardEvent) => handle(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  const change = (value: boolean): void => {
    setEnabled(value);
    try {
      localStorage.setItem(storageKey, value ? "on" : "off");
    } catch {
      // This tab still honours the user's choice when browser storage is unavailable.
    }
  };
  return {change, enabled, open, origin, setOpen, show};
}

export function ReviewKeyboardShortcuts({
  shortcuts: {change, enabled, open, origin, setOpen},
}: {
  readonly shortcuts: ReturnType<typeof useReviewShortcuts>;
}) {
  const apple = /Mac|iPhone|iPad/u.test(navigator.platform);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(visible) => {
        // A preview with tabIndex -1 is a valid return point. The dialog's
        // automatic focus finder would go to its first tabbable child instead.
        if (!visible) origin.current?.focus({preventScroll: true});
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
        <Dialog.Popup className="as-keyboard-shortcuts" finalFocus={false}>
          <header>
            <Dialog.Title className="as-keyboard-shortcuts__title">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close aria-label="Close shortcuts" className="as-icon-button">
              <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} size={18} strokeWidth={1.8} />
            </Dialog.Close>
          </header>
          <label>
            <input checked={enabled} onChange={(event) => change(event.currentTarget.checked)} type="checkbox" />
            Enable single-key shortcuts
          </label>
          <section aria-labelledby="review-shortcuts-navigation">
            <h3 id="review-shortcuts-navigation">Navigate</h3>
            <dl>
              <div><dt>Previous artifact</dt><dd><kbd>K</kbd><span>or</span><kbd>↑</kbd></dd></div>
              <div><dt>Next artifact</dt><dd><kbd>J</kbd><span>or</span><kbd>↓</kbd></dd></div>
              <div><dt>Search artifacts</dt><dd><kbd>/</kbd></dd></div>
              <div><dt>Artifact catalog</dt><dd><kbd>[</kbd></dd></div>
              <div><dt>Inspector or comments</dt><dd><kbd>]</kbd></dd></div>
              <div><dt>Add a comment</dt><dd><kbd>C</kbd></dd></div>
              <div><dt>Switch Annotate and Interact</dt><dd><kbd>A</kbd></dd></div>
              <div><dt>Full screen</dt><dd><kbd>F</kbd></dd></div>
              <div><dt>Keyboard shortcuts</dt><dd><kbd>?</kbd></dd></div>
            </dl>
          </section>
          <section aria-labelledby="review-shortcuts-always">
            <h3 id="review-shortcuts-always">Always available</h3>
            <dl>
              <div><dt>Search artifacts</dt><dd><kbd>{apple ? "⌘" : "Ctrl"}</kbd><span>+</span><kbd>K</kbd></dd></div>
              <div><dt>Open first search result</dt><dd><kbd>Enter</kbd></dd></div>
              <div><dt>Comment on selected text</dt><dd><kbd>Enter</kbd></dd></div>
              <div><dt>Back or close current layer</dt><dd><kbd>Esc</kbd></dd></div>
              <div><dt>Reset focused panel width</dt><dd><kbd>Shift</kbd><span>+</span><kbd>Enter</kbd></dd></div>
              <div><dt>Reveal hidden viewer controls</dt><dd><kbd>{apple ? "⌘" : "Ctrl"}</kbd><span>+</span><kbd>\</kbd></dd></div>
            </dl>
          </section>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
