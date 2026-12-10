import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import styles from "./Menu.module.css";

export type MenuItem = {
  id: string;
  label: ReactNode;
  ariaLabel?: string;
  role?: "menuitem" | "menuitemradio";
  checked?: boolean;
  onSelect: () => void;
  keepFocusOnClose?: boolean;
};

export type MenuGroup = {
  id: string;
  label: ReactNode;
  trailing?: ReactNode;
  items: readonly MenuItem[];
};

export type MenuPlacement = {
  left: number;
  right: number;
  width: number;
  maxHeight: number;
  offsetLeft: number;
  direction: "above" | "below";
};

export type MenuProps = {
  label: ReactNode;
  ariaLabel: string;
  triggerClassName?: string;
  menuClassName?: string;
  groupHeadingClassName?: string;
  itemClassName?: string;
  groups: readonly MenuGroup[];
  footerItems?: readonly MenuItem[];
  onOpenChange?: (open: boolean) => void;
};

export function computeMenuPlacement(
  anchorRect: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  innerWidth: number,
  innerHeight: number,
  gutter = 16,
  preferredWidth = 280,
  containerTop = 0,
  containerBottom = innerHeight,
): MenuPlacement {
  const width = Math.min(preferredWidth, Math.max(0, innerWidth - gutter * 2));
  const maxLeft = Math.max(0, innerWidth - gutter - width);
  const minLeft = innerWidth >= gutter * 2 ? gutter : 0;
  const left = Math.max(minLeft, Math.min(anchorRect.left, maxLeft));
  const right = left + width;
  const offsetLeft = left - anchorRect.left;
  const above = Math.max(0, anchorRect.top - containerTop - 16);
  const below = Math.max(0, containerBottom - anchorRect.bottom - 16);
  const direction = below > above ? "below" : "above";
  const maxHeight = Math.floor(direction === "above" ? above : below);
  return { left, right, width, maxHeight, offsetLeft, direction };
}

function joinClasses(...names: (string | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

export function Menu({
  label,
  ariaLabel,
  triggerClassName,
  menuClassName,
  groupHeadingClassName,
  itemClassName,
  groups,
  footerItems,
  onOpenChange,
}: MenuProps): ReactElement {
  const buttonId = useId();
  const baseId = useId();
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<MenuPlacement>(() => ({
    left: 16,
    right: 296,
    width: 280,
    maxHeight: 360,
    offsetLeft: 0,
    direction: "above",
  }));

  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const initialFocusRef = useRef<"first" | "last" | null>(null);
  const returnFocusRef = useRef(false);
  const wasOpenRef = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const updatePlacement = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const scrollContainer = button.closest<HTMLElement>('[data-scroll="top"]');
    const bounds = scrollContainer?.getBoundingClientRect();
    setPlacement(
      computeMenuPlacement(
        button.getBoundingClientRect(),
        window.innerWidth,
        window.innerHeight,
        16,
        280,
        bounds?.top ?? 0,
        bounds?.bottom || window.innerHeight,
      ),
    );
  }, []);

  const openMenu = useCallback((focusTarget: "first" | "last") => {
    initialFocusRef.current = focusTarget;
    returnFocusRef.current = false;
    setOpen(true);
  }, []);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    initialFocusRef.current = null;
    returnFocusRef.current = restoreFocus;
    setOpen(false);
  }, []);

  useLayoutEffect(() => {
    const prevOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !prevOpen) {
      updatePlacement();
      const items = menuRef.current
        ? [...menuRef.current.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')]
        : [];
      const target = initialFocusRef.current === "last" ? items.at(-1) : items[0];
      initialFocusRef.current = null;
      target?.focus();
    } else if (!open && prevOpen) {
      if (returnFocusRef.current) {
        returnFocusRef.current = false;
        buttonRef.current?.focus();
      }
    }
    if (open !== prevOpen) {
      onOpenChangeRef.current?.(open);
    }
  }, [open, updatePlacement]);

  useEffect(() => {
    if (!open) return;
    const onOutsidePointer = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        closeMenu(false);
      }
    };
    const onResize = () => updatePlacement();
    document.addEventListener("mousedown", onOutsidePointer);
    document.addEventListener("click", onOutsidePointer);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onOutsidePointer);
      document.removeEventListener("click", onOutsidePointer);
      window.removeEventListener("resize", onResize);
    };
  }, [closeMenu, open, updatePlacement]);

  const handleSelectItem = (item: MenuItem) => {
    item.onSelect();
    closeMenu(item.keepFocusOnClose ?? true);
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (open) return;
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault();
      openMenu("first");
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openMenu("last");
    }
  };

  const handleContainerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    const items = menuRef.current
      ? [...menuRef.current.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')]
      : [];
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const nextIndex = currentIndex < 0 ? 0 : Math.min(currentIndex + 1, items.length - 1);
      items[nextIndex]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const prevIndex = currentIndex < 0 ? items.length - 1 : Math.max(currentIndex - 1, 0);
      items[prevIndex]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items.at(-1)?.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      const focused = currentIndex >= 0 ? items[currentIndex] : undefined;
      if (focused) {
        event.preventDefault();
        focused.click();
      }
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: container handles menu keyboard navigation (Escape, Tab, arrows) across trigger and menu.
    <div ref={containerRef} className={styles.container} onKeyDown={handleContainerKeyDown}>
      <button
        ref={buttonRef}
        id={buttonId}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={joinClasses(styles.trigger, triggerClassName)}
        onClick={() => {
          if (open) closeMenu(true);
          else openMenu("first");
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        {label}
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-labelledby={buttonId}
          data-placement={placement.direction}
          data-left={placement.left}
          data-right={placement.right}
          data-width={placement.width}
          style={{
            left: `${placement.offsetLeft}px`,
            width: `${placement.width}px`,
            maxHeight: `${placement.maxHeight}px`,
          }}
          className={joinClasses(styles.menu, menuClassName)}
        >
          {groups.map((group) => {
            const headingId = `${baseId}-group-${group.id}`;
            return (
              <div key={group.id} role="group" aria-labelledby={headingId} className={styles.group}>
                <div className={joinClasses(styles.groupHeading, groupHeadingClassName)}>
                  <span id={headingId}>{group.label}</span>
                  {group.trailing}
                </div>
                {group.items.map((item) =>
                  item.role === "menuitemradio" ? (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={Boolean(item.checked)}
                      aria-label={item.ariaLabel}
                      tabIndex={-1}
                      className={joinClasses(styles.option, itemClassName)}
                      onClick={() => handleSelectItem(item)}
                    >
                      {item.label}
                    </button>
                  ) : (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      aria-label={item.ariaLabel}
                      tabIndex={-1}
                      className={joinClasses(styles.option, itemClassName)}
                      onClick={() => handleSelectItem(item)}
                    >
                      {item.label}
                    </button>
                  ),
                )}
              </div>
            );
          })}
          {footerItems && footerItems.length > 0 && (
            <div className={styles.footer}>
              {footerItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role={item.role ?? "menuitem"}
                  aria-label={item.ariaLabel}
                  tabIndex={-1}
                  className={joinClasses(styles.option, itemClassName)}
                  onClick={() => handleSelectItem(item)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
