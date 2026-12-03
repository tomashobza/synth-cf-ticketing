type Child = Node | string | number | null | undefined | false;
type Props = Record<string, string | number | boolean | EventListener | undefined | null>;

/** Minimal element factory: `on*` props become listeners, booleans toggle attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      el.setAttribute(key, "");
    } else {
      el.setAttribute(key, String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === "object" ? child : String(child));
  }
  return el;
}

export function replaceChildren(root: Element, ...nodes: Node[]): void {
  root.replaceChildren(...nodes);
}

/** Drops falsy entries so conditional children can be written inline. */
export function compact(
  ...children: (Node | string | false | null | undefined)[]
): (Node | string)[] {
  return children.filter(
    (c): c is Node | string => c !== false && c !== null && c !== undefined && c !== "",
  );
}
