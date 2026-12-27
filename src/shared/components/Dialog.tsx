import { useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { FinanceRefreshNotice } from "./FinanceRefreshNotice";
import { useModalFocus } from "./useModalFocus";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  eyebrow?: string;
  headerActions?: ReactNode;
  footer?: ReactNode;
  size?: "standard" | "wide";
  className?: string;
}

export function Dialog({
  title,
  onClose,
  children,
  eyebrow,
  headerActions,
  footer,
  size = "standard",
  className,
}: DialogProps) {
  const titleId = useId();
  const surfaceRef = useRef<HTMLElement>(null);
  useModalFocus(surfaceRef);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className={[
          "dialog-surface",
          size === "wide" ? "dialog-surface-wide" : "",
          className,
        ].filter(Boolean).join(" ")}
        onKeyDown={handleKeyDown}
        ref={surfaceRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="dialog-header">
          <div>
            {eyebrow && <p className="section-label">{eyebrow}</p>}
            <h2 id={titleId}>{title}</h2>
          </div>
          {headerActions}
          <button className="icon-button" type="button" aria-label="关闭" onClick={onClose}>×</button>
        </header>
        <div className="dialog-body"><FinanceRefreshNotice />{children}</div>
        {footer && <footer className="dialog-actions">{footer}</footer>}
      </section>
    </div>,
    document.body,
  );
}
