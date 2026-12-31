import streamDeck, {
    action,
    DialAction,
    DialRotateEvent,
    DialUpEvent,
    DidReceiveSettingsEvent,
    SingletonAction,
    TouchTapEvent,
    WillAppearEvent,
    type JsonValue,
    type SendToPluginEvent,
} from '@elgato/streamdeck';
import type { GlobalSettings, Light } from '../sdpi';
import { currentLights, setLightsCCT, setLightsHST, toggleLights } from '../ipc';
import { Gel, hsvHex, listGels } from '../gels';

const ICON = 'imgs/actions/hue/icon';

/**
 * A dial that steps through the app's gel presets on RGB lights.
 * Turn = next / previous gel, press = gel off / back on, tap the strip = lights on / off.
 */
@action({ UUID: 'com.beyondcow.neewerlite.lightcontrol.gel' })
export class GelControl extends SingletonAction<GelSettings> {
    override async onWillAppear(ev: WillAppearEvent<GelSettings>): Promise<void> {
        if (!ev.action.isDial()) return;
        this.#render(ev.action, ev.payload.settings);
    }

    override onDidReceiveSettings(ev: DidReceiveSettingsEvent<GelSettings>): void {
        if (!ev.action.isDial()) return;
        const settings = ev.payload.settings;
        // The intensity or light-loss option changed in the settings page: re-send the active gel.
        if (settings.active && this.#currentGel(settings)) {
            this.#apply(ev.action, settings, false);
        } else {
            this.#render(ev.action, settings);
        }
    }

    override onDialRotate(ev: DialRotateEvent<GelSettings>): void {
        const settings = ev.payload.settings;
        const gels = listGels(settings.category);
        const lights = this.#targets(settings);
        if (lights.length === 0 || gels.length === 0) {
            this.#render(ev.action, settings, true);
            return;
        }
        const current = gels.findIndex((g) => g.id === settings.gelId);
        let next: number;
        if (current < 0 || !settings.active) {
            // Nothing on the lights yet: the first click lands on the first (or last shown) gel.
            next = current < 0 ? (ev.payload.ticks > 0 ? 0 : gels.length - 1) : current;
        } else {
            next = (((current + ev.payload.ticks) % gels.length) + gels.length) % gels.length;
        }
        if (!settings.active) this.#rememberPriorState(settings, lights);
        settings.gelId = gels[next].id;
        settings.active = true;
        this.#apply(ev.action, settings, true);
    }

    override onDialUp(ev: DialUpEvent<GelSettings>): void {
        const settings = ev.payload.settings;
        const lights = this.#targets(settings);
        if (lights.length === 0) {
            this.#render(ev.action, settings, true);
            return;
        }
        if (settings.active) {
            // Gel off: back to the white light the lights had before the gel went on.
            settings.active = false;
            ev.action.setSettings(settings);
            const brightness = settings.priorBrightness ?? this.#intensity(settings, lights);
            const temperature = settings.priorTemperature ?? 56;
            setLightsCCT(
                lights.map((l) => l.id),
                brightness,
                temperature
            ).catch((err) => streamDeck.logger.error('gel: restoring white light failed:', err));
            this.#render(ev.action, settings);
        } else if (this.#currentGel(settings)) {
            this.#rememberPriorState(settings, lights);
            settings.active = true;
            this.#apply(ev.action, settings, true);
        }
    }

    override onTouchTap(ev: TouchTapEvent<GelSettings>): void {
        const lights = this.#targets(ev.payload.settings);
        if (lights.length === 0) return;
        const turnOn = !lights.some((l) => l.state == 1);
        toggleLights(
            lights.map((l) => l.id),
            turnOn
        ).catch((err) => streamDeck.logger.error('gel: toggleLights failed:', err));
    }

    override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, GelSettings>): Promise<void> {
        if (ev.payload instanceof Object && 'event' in ev.payload && ev.payload.event === 'deviceList') {
            const { lights = [] } = await streamDeck.settings.getGlobalSettings<GlobalSettings>();
            streamDeck.ui.current?.sendToPropertyInspector({
                event: 'deviceList',
                items: lights
                    .filter((light) => light.supportRGB)
                    .map((light) => ({ label: light.name, value: light.id, disabled: light.state == -1 })),
            });
        }
    }

    /** Selected lights that are connected and can show colour. */
    #targets(settings: GelSettings): Light[] {
        const selected = settings.selectedLights ?? [];
        return currentLights().lights.filter(
            (l) => selected.includes(l.id) && l.state != -1 && Number(l.supportRGB) == 1
        );
    }

    #currentGel(settings: GelSettings): Gel | undefined {
        return listGels(settings.category).find((g) => g.id === settings.gelId);
    }

    /** Brightness before any gel light loss. Taken from the first light the first time, then kept. */
    #intensity(settings: GelSettings, lights: Light[]): number {
        const stored = Number(settings.intensity);
        if (Number.isFinite(stored) && stored > 0) return Math.min(100, stored);
        const fromLight = Number(lights[0]?.brightness);
        return Number.isFinite(fromLight) && fromLight > 0 ? fromLight : 50;
    }

    #rememberPriorState(settings: GelSettings, lights: Light[]): void {
        const first = lights[0];
        if (!first) return;
        settings.priorBrightness = Number(first.brightness);
        settings.priorTemperature = Number(first.temperature);
    }

    #apply(dial: DialAction<GelSettings>, settings: GelSettings, save: boolean): void {
        const gel = this.#currentGel(settings);
        const lights = this.#targets(settings);
        if (!gel || lights.length === 0) {
            this.#render(dial, settings, lights.length === 0);
            return;
        }
        const intensity = this.#intensity(settings, lights);
        if (save) {
            settings.intensity = intensity;
            dial.setSettings(settings);
        }
        // Same rule as the app's "Full Colour" gel mode: brightness is scaled by the gel's transmission.
        const lossOn = settings.lightLoss !== false && settings.lightLoss !== 'false';
        const brightness = lossOn
            ? Math.max(1, Math.round((intensity * gel.transmissionPercent) / 100))
            : Math.round(intensity);
        const ids = lights.map((l) => l.id);
        const off = lights.filter((l) => l.state == 0).map((l) => l.id);
        const send = () => setLightsHST(ids, brightness, gel.saturation, hsvHex(gel.hue, 100).slice(1));
        (off.length > 0 ? toggleLights(off, true).then(send) : send()).catch((err) =>
            streamDeck.logger.error('gel: setLightsHST failed:', err)
        );
        this.#render(dial, settings);
    }

    #render(dial: DialAction<GelSettings>, settings: GelSettings, warn = false): void {
        const gels = listGels(settings.category);
        const index = gels.findIndex((g) => g.id === settings.gelId);
        const gel = index >= 0 ? gels[index] : undefined;
        const title = streamDeck.i18n.t('gel') + (warn ? ' ⚠️' : '');
        if (!gel || !settings.active) {
            dial.setFeedback({
                title,
                icon: ICON,
                value: { value: gel ? `${gel.name} (off)` : streamDeck.i18n.t('gel_none'), font: { size: 14 } },
                indicator: { value: 0 },
            });
            return;
        }
        const colour = hsvHex(gel.hue, gel.saturation);
        dial.setFeedback({
            title,
            icon: swatch(colour),
            value: { value: gel.name, font: { size: gel.name.length > 12 ? 13 : 16 } },
            indicator: {
                value: gels.length > 1 ? Math.round((index / (gels.length - 1)) * 100) : 100,
                bar_fill_c: colour,
            },
        });
    }
}

function swatch(colour: string): string {
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48">` +
        `<rect x="6" y="6" width="36" height="36" rx="6" fill="${colour}" stroke="#ffffff" stroke-width="2"/></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

type GelSettings = {
    selectedLights?: string[];
    category?: string; // "all" | "CC" | "Creative"
    gelId?: string;
    active?: boolean;
    intensity?: number;
    lightLoss?: boolean | string;
    priorBrightness?: number;
    priorTemperature?: number;
};
