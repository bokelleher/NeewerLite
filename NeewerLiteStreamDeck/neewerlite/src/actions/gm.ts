import streamDeck, {
    action,
    DialAction,
    DialRotateEvent,
    DialUpEvent,
    SingletonAction,
    TouchTapEvent,
    WillAppearEvent,
    type JsonValue,
    type SendToPluginEvent,
} from '@elgato/streamdeck';
import type { Light } from '../sdpi';
import { onLightsUpdated, setLightsGM, toggleLights } from '../ipc';
import { answerDeviceList, clamp, connectedLights, RECENT_MS } from './common';

const ICON = 'imgs/actions/temperature/icon';

/**
 * A dial for green–magenta tint on white light, -50 (green) to 50 (magenta).
 * Turn = 1 per click, press = back to neutral, tap the strip = lights on / off.
 * Only lights the app reports as GM-capable are driven; setting GM puts them in white (CCT) mode.
 */
@action({ UUID: 'com.beyondcow.neewerlite.lightcontrol.gm' })
export class GMControl extends SingletonAction<GMSettings> {
    /** Last value sent per dial, so quick turns build on each other, not on a stale reading. */
    #sent = new Map<string, { gm: number; at: number }>();
    #shown = new Map<string, string>();
    #listening = false;

    override onWillAppear(ev: WillAppearEvent<GMSettings>): void {
        if (!ev.action.isDial()) return;
        this.#render(ev.action, ev.payload.settings);
        if (!this.#listening) {
            this.#listening = true;
            // Follow changes made in the app itself.
            onLightsUpdated(() => {
                for (const dial of this.actions) {
                    if (dial.isDial()) dial.getSettings().then((settings) => this.#render(dial, settings));
                }
            });
        }
    }

    override onDialRotate(ev: DialRotateEvent<GMSettings>): void {
        const lights = this.#targets(ev.payload.settings);
        if (lights.length === 0) return this.#render(ev.action, ev.payload.settings);
        this.#set(ev.action, ev.payload.settings, lights, this.#current(ev.action.id, lights) + ev.payload.ticks);
    }

    override onDialUp(ev: DialUpEvent<GMSettings>): void {
        const lights = this.#targets(ev.payload.settings);
        if (lights.length === 0) return this.#render(ev.action, ev.payload.settings);
        this.#set(ev.action, ev.payload.settings, lights, 0);
    }

    override onTouchTap(ev: TouchTapEvent<GMSettings>): void {
        const lights = this.#targets(ev.payload.settings);
        if (lights.length === 0) return;
        toggleLights(
            lights.map((l) => l.id),
            !lights.some((l) => l.state == 1)
        ).catch((err) => streamDeck.logger.error('gm: toggleLights failed:', err));
    }

    override onSendToPlugin(ev: SendToPluginEvent<JsonValue, GMSettings>): void {
        answerDeviceList(ev, (light) => Number(light.supportGM) == 1);
    }

    #targets(settings: GMSettings): Light[] {
        return connectedLights(settings.selectedLights).filter((l) => Number(l.supportGM) == 1);
    }

    #current(context: string, lights: Light[]): number {
        const sent = this.#sent.get(context);
        if (sent && Date.now() - sent.at < RECENT_MS) return sent.gm;
        return Number(lights[0]?.gm ?? 0);
    }

    #set(dial: DialAction<GMSettings>, settings: GMSettings, lights: Light[], value: number): void {
        const gm = clamp(Math.round(value), -50, 50);
        this.#sent.set(dial.id, { gm, at: Date.now() });
        setLightsGM(
            lights.map((l) => l.id),
            gm
        ).catch((err) => streamDeck.logger.error('gm: setLightsGM failed:', err));
        this.#render(dial, settings);
    }

    #render(dial: DialAction<GMSettings>, settings: GMSettings): void {
        const lights = this.#targets(settings);
        const gm = lights.length > 0 ? this.#current(dial.id, lights) : 0;
        const text = lights.length === 0 ? '—' : gm === 0 ? '0' : gm > 0 ? `M +${gm}` : `G +${-gm}`;
        const key = `${lights.length === 0}|${text}`;
        if (this.#shown.get(dial.id) === key) return;
        this.#shown.set(dial.id, key);
        dial.setFeedback({
            title: streamDeck.i18n.t('gm') + (lights.length === 0 ? ' ⚠️' : ''),
            icon: ICON,
            value: text,
            indicator: { value: gm + 50, bar_bg_c: '0:#00d060,0.5:#ffffff,1:#ff30c0' },
        });
    }
}

type GMSettings = {
    selectedLights?: string[];
};
