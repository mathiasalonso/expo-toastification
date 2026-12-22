import type { PropsWithChildren, JSX } from "react";

import { ToastHost } from "./ToastHost";

export interface ToastProviderProps extends PropsWithChildren {
    /**
     * Restrict this host to toasts published with a matching `scope`.
     * Defaults to `"default"`.
     */
    scope?: string;

    /**
     * Max number of toasts this scope displays simultaneously. Defaults to the
     * global `maxToasts` set with `configureToasts`.
     */
    maxToasts?: number;
}

export function ToastProvider(props: ToastProviderProps): JSX.Element {
    const { children, scope = "default", maxToasts } = props;

    return (
        <>
            {children}
            <ToastHost scope={scope} maxToasts={maxToasts} />
        </>
    );
}
