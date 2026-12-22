import { useLayoutEffect, useRef } from "react";
import type { JSX } from "react";
import { Platform, StyleSheet, View } from "react-native";

import type { ToastInternal } from "../types";
import { ToastItem } from "./ToastItem";

export interface ToastSlotProps {
    toast: ToastInternal;
}

/** The few DOM members used below; the library is not compiled with DOM types. */
interface WebElement {
    readonly offsetTop: number;
    readonly offsetParent: { readonly offsetHeight: number } | null;
    animate?: (
        keyframes: ReadonlyArray<{ transform: string }>,
        options: { duration: number; easing: string }
    ) => { cancel: () => void };
    getBoundingClientRect: () => { readonly top: number };
}

const REFLOW_DURATION = 250;

function prefersReducedMotion(): boolean {
    const { matchMedia } = globalThis as {
        matchMedia?: (query: string) => { readonly matches: boolean };
    };
    return matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/**
 * Web has no `LayoutAnimation`, so slide each toast from its previous place in
 * the stack to the new one whenever the host re-renders.
 */
function WebToastSlot(props: ToastSlotProps): JSX.Element {
    const { toast } = props;
    const ref = useRef<View>(null);
    const last = useRef<{ position: string; offset: number } | null>(null);
    const running = useRef<{ cancel: () => void } | null>(null);

    useLayoutEffect(() => {
        const element = ref.current as unknown as WebElement | null;
        if (element == null) return;

        // Measure from the edge the stack is anchored to, which stays put when
        // toasts come and go.
        const { position } = toast.options;
        const offset =
            position === "bottom"
                ? element.offsetTop - (element.offsetParent?.offsetHeight ?? 0)
                : element.offsetTop;

        const previous = last.current;
        last.current = { position, offset };
        if (previous == null || previous.position !== position) return;
        if (previous.offset === offset) return;
        if (element.animate == null || prefersReducedMotion()) return;

        // Continue from wherever an unfinished slide had got to.
        const animatedTop = element.getBoundingClientRect().top;
        running.current?.cancel();
        const pending = animatedTop - element.getBoundingClientRect().top;

        const delta = previous.offset - offset + pending;
        running.current = element.animate(
            [
                { transform: `translateY(${delta}px)` },
                { transform: "translateY(0px)" },
            ],
            { duration: REFLOW_DURATION, easing: "ease-in-out" }
        );
    });

    return (
        <View ref={ref} pointerEvents="box-none" style={styles.slot}>
            <ToastItem toast={toast} />
        </View>
    );
}

function NativeToastSlot(props: ToastSlotProps): JSX.Element {
    return <ToastItem toast={props.toast} />;
}

/** Places one toast in the stack. */
export const ToastSlot = Platform.OS === "web" ? WebToastSlot : NativeToastSlot;

const styles = StyleSheet.create({
    slot: {
        width: "100%",
        alignItems: "center",
    },
});
