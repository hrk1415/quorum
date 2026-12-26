import type { AnchorHTMLAttributes, MouseEvent } from "react";

export type Navigate = (to: string) => void;

interface AppLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  navigate: Navigate;
}

/**
 * An ordinary anchor that also works as a client-side route link for plain
 * left clicks. Modifier clicks, middle clicks and new-tab intents fall through
 * to the browser.
 */
export function AppLink({ href, navigate, onClick, children, ...rest }: AppLinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    if (rest.target && rest.target !== "_self") return;
    event.preventDefault();
    navigate(href);
  };

  return (
    <a href={href} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
