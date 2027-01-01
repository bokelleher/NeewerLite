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
import { getFX17Items, getFX9Items, type FXItem, type Light } from '../sdpi';
import { setLightsCCT, setLightsScene, toggleLights } from '../ipc';
import { answerDeviceList, connectedLights } from './common';

const ICON = 'imgs/actions/fx/icon';

/**
 * A dial that steps through the lights' built-in scenes (effects).
 * Turn = next / previous scene, press = scene off (back to white) / on, tap the strip = lights on / off.
 */
@action({ UUID: 'com.beyondcow.neewerlite.lightcontrol.scene' })
export class SceneControl extends SingletonAction<SceneSettings> {
    override onWillAppear(ev: WillAppearEvent<SceneSettings>): void {
        if (!ev.action.isDial()) return;
        this.#render(ev.action, ev.payload.settings);
    }

    override onDialRotate(ev: DialRotateEvent<SceneSettings>): void {
        const settings = ev.payload.settings;
        const lights = this.#targets(settings);
        if (lights.length === 0) return this.#render(ev.action, settings, true);
        const scenes = this.#scenes(lights);
        const current = Number(settings.scene);
        let next: number;
        if (!settings.active || !(current >= 1 && current <= scenes.length)) {
            // Nothing running: the first click starts the scene shown, or the first / last one.
            next = current >= 1 && current <= scenes.length ? current : ev.payload.ticks > 0 ? 1 : scenes.length;
        } else {
            next = ((((current - 1 + ev.payload.ticks) % scenes.length) + scenes.length) % scenes.length) + 1;
        }
        if (!settings.active) this.#rememberPriorState(settings, lights);
        settings.scene = next;
        settings.active = true;
        this.#start(ev.action, settings, lights);
    }

    override onDialUp(ev: DialUpEvent<SceneSettings>): void {
        const settings = ev.payload.settings;
        const lights = this.#targets(settings);
        if (lights.length === 0) return this.#render(ev.action, settings, true);
        if (settings.active) {
            settings.active = false;
            ev.action.setSettings(settings);
            setLightsCCT(
                lights.map((l) => l.id),
                settings.priorBrightness ?? Number(lights[0].brightness),
                settings.priorTemperature ?? 56
            ).catch((err) => streamDeck.logger.error('scene: restoring white light failed:', err));
            this.#render(ev.action, settings);
        } else if (Number(settings.scene) >= 1) {
            this.#rememberPriorState(settings, lights);
            settings.active = true;
            this.#start(ev.action, settings, lights);
        }
    }

    override onTouchTap(ev: TouchTapEvent<SceneSettings>): void {
        const lights = this.#targets(ev.payload.settings);
        if (lights.length === 0) return;
        toggleLights(
            lights.map((l) => l.id),
            !lights.some((l) => l.state == 1)
        ).catch((err) => streamDeck.logger.error('scene: toggleLights failed:', err));
    }

    override onSendToPlugin(ev: SendToPluginEvent<JsonValue, SceneSettings>): void {
        answerDeviceList(ev, (light) => Number(light.maxChannel) > 0);
    }

    /** Selected, connected lights that have scenes (the app reports the count as maxChannel). */
    #targets(settings: SceneSettings): Light[] {
        return connectedLights(settings.selectedLights).filter((l) => Number(l.maxChannel) > 0);
    }

    /**
     * Scene names: the 9-scene list only when every target is a 9-scene light, and the extra
     * "Music" scene when at least one target has 18 (the app skips it on lights that lack it).
     */
    #scenes(lights: Light[]): FXItem[] {
        if (lights.length > 0 && lights.every((l) => Number(l.maxChannel) <= 9)) return getFX9Items();
        const scenes = getFX17Items();
        if (lights.some((l) => Number(l.maxChannel) >= 18)) scenes.push({ value: '18', label: 'Music' });
        return scenes;
    }

    #rememberPriorState(settings: SceneSettings, lights: Light[]): void {
        settings.priorBrightness = Number(lights[0].brightness);
        settings.priorTemperature = Number(lights[0].temperature);
    }

    #start(dial: DialAction<SceneSettings>, settings: SceneSettings, lights: Light[]): void {
        dial.setSettings(settings);
        const ids = lights.map((l) => l.id);
        const off = lights.filter((l) => l.state == 0).map((l) => l.id);
        const send = () => setLightsScene(ids, Number(settings.scene));
        (off.length > 0 ? toggleLights(off, true).then(send) : send()).catch((err) =>
            streamDeck.logger.error('scene: setLightsScene failed:', err)
        );
        this.#render(dial, settings);
    }

    #render(dial: DialAction<SceneSettings>, settings: SceneSettings, warn = false): void {
        const scenes = this.#scenes(this.#targets(settings));
        const index = Number(settings.scene);
        const scene = index >= 1 && index <= scenes.length ? scenes[index - 1] : undefined;
        const name = scene ? scene.label : streamDeck.i18n.t('scene_none');
        const text = scene && !settings.active ? `${name} (off)` : name;
        dial.setFeedback({
            title: streamDeck.i18n.t('scene') + (warn ? ' ⚠️' : ''),
            icon: ICON,
            value: { value: text, font: { size: text.length > 12 ? 13 : 16 } },
            indicator: {
                value: scene && settings.active ? Math.round(((index - 1) / (scenes.length - 1)) * 100) : 0,
            },
        });
    }
}

type SceneSettings = {
    selectedLights?: string[];
    scene?: number; // 1-based
    active?: boolean;
    priorBrightness?: number;
    priorTemperature?: number;
};
