import { useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import {
    LayoutAnimation,
    Platform,
    StyleSheet,
    UIManager,
    View,
    type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { toastManager } from "../core/toast-manager";
import type { ToastInternal } from "../types";
import { ToastSlot } from "./ToastSlot";

if (
    Platform.OS === "android" &&
    UIManager.setLayoutAnimationEnabledExperimental
) {
    UIManager.setLayoutAnimationEnabledExperimental(true);
}

export interface ToastHostProps {
    scope?: string;
    maxToasts?: number;
}

export function ToastHost(props: ToastHostProps): JSX.Element {
    const { scope = "default", maxToasts } = props;
    const insets = useSafeAreaInsets();

    const [toasts, setToasts] = useState<ReadonlyArray<ToastInternal>>([]);

    // Declared before the subscription so the first emission already respects
    // this host's limit.
    useEffect(() => {
        if (maxToasts === undefined) return;
        return toastManager.setScopeLimit(scope, maxToasts);
    }, [scope, maxToasts]);

    useEffect(() => {
        const unregisterHost = toastManager.registerHost(scope);
        // The first emission fires synchronously on subscribe with the current
        // state; don't animate that initial paint.
        let isFirstEmission = true;
        const unsubscribe = toastManager.subscribe((next) => {
            if (!isFirstEmission) {
                LayoutAnimation.configureNext(
                    LayoutAnimation.Presets.easeInEaseOut
                );
            }
            isFirstEmission = false;
            setToasts(next.filter((t) => t.options.scope === scope));
        });
        return () => {
            unsubscribe();
            unregisterHost();
        };
    }, [scope]);

    const topToasts = useMemo(
        (): ReadonlyArray<ToastInternal> =>
            toasts.filter((t) => t.options.position === "top"),
        [toasts]
    );

    const bottomToasts = useMemo(
        (): ReadonlyArray<ToastInternal> =>
            toasts.filter((t) => t.options.position === "bottom"),
        [toasts]
    );

    return (
        <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, webHostStyle]}>
            <View
                pointerEvents="box-none"
                style={[styles.stack, { top: insets.top + 12 }]}
            >
                <View pointerEvents="box-none" style={styles.column}>
                    {topToasts.map((toast) => (
                        <ToastSlot key={toast.id} toast={toast} />
                    ))}
                </View>
            </View>

            <View
                pointerEvents="box-none"
                style={[styles.stack, { bottom: insets.bottom + 12 }]}
            >
                <View pointerEvents="box-none" style={styles.column}>
                    {bottomToasts.map((toast) => (
                        <ToastSlot key={toast.id} toast={toast} />
                    ))}
                </View>
            </View>
        </View>
    );
}

// Toasts wait off-screen before sliding in; on web that would widen the page.
// `clip` leaves the vertical axis alone. Not part of React Native's style types.
const webHostStyle =
    Platform.OS === "web"
        ? ({ overflowX: "clip" } as unknown as ViewStyle)
        : null;

const styles = StyleSheet.create({
    stack: {
        position: "absolute",
        width: "100%",
        alignItems: "center",
        paddingHorizontal: 16,
    },
    // Toasts are at least 80% of this wide, so 600 keeps that minimum from
    // exceeding their 480 maximum on tablets and desktop.
    column: {
        width: "100%",
        maxWidth: 600,
        alignItems: "center",
    },
});
