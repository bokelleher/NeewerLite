import streamDeck, { type JsonValue, type SendToPluginEvent } from '@elgato/streamdeck';
import type { Light } from '../sdpi';
import { currentLights, setLightsBrightness } from '../ipc';

/** How long a dial trusts what it last sent over what the app reports back. */
export const RECENT_MS = 2500;

/** Answers the settings page's "deviceList" request with the lights that pass `accept`. */
export function answerDeviceList(ev: SendToPluginEvent<JsonValue, any>, accept: (light: Light) => boolean): void {
    if (!(ev.payload instanceof Object) || !('event' in ev.payload) || ev.payload.event !== 'deviceList') return;
    streamDeck.ui.current?.sendToPropertyInspector({
        event: 'deviceList',
        items: currentLights()
            .lights.filter(accept)
            .map((light) => ({ label: light.name, value: light.id, disabled: light.state == -1 })),
    });
}

/** The connected lights among `ids`, in the order of `ids`. */
export function connectedLights(ids: string[] | undefined): Light[] {
    const { lights } = currentLights();
    const found: Light[] = [];
    for (const id of ids ?? []) {
        const light = lights.find((l) => l.id === id && l.state != -1);
        if (light) found.push(light);
    }
    return found;
}

/**
 * Sends per-light brightness levels, at most one batch every 80 ms. A fast spin of the dial
 * would otherwise queue a Bluetooth write per light per click; only the newest levels matter.
 */
export class BrightnessSender {
    #pending: Map<string, number> | undefined;
    #timer: NodeJS.Timeout | undefined;
    #lastSent = 0;

    send(levels: Map<string, number>): void {
        this.#pending = levels;
        if (this.#timer) return;
        const wait = Math.max(0, 80 - (Date.now() - this.#lastSent));
        this.#timer = setTimeout(() => this.#flush(), wait);
    }

    #flush(): void {
        this.#timer = undefined;
        const levels = this.#pending;
        this.#pending = undefined;
        if (!levels) return;
        this.#lastSent = Date.now();
        // Lights that land on the same level go in one request.
        const byLevel = new Map<number, string[]>();
        for (const [id, level] of levels) byLevel.set(level, [...(byLevel.get(level) ?? []), id]);
        for (const [level, ids] of byLevel) {
            setLightsBrightness(ids, level).catch((err) =>
                streamDeck.logger.error('setLightsBrightness failed:', err)
            );
        }
    }
}

export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
