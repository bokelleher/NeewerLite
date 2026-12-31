import streamDeck, {
    action,
    DialAction,
    DialRotateEvent,
    DialUpEvent,
    SingletonAction,
    WillAppearEvent,
    type JsonValue,
    type SendToPluginEvent,
} from '@elgato/streamdeck';
import type { Light } from '../sdpi';
import { onLightsUpdated, toggleLights } from '../ipc';
import { answerDeviceList, BrightnessSender, clamp, connectedLights, RECENT_MS } from './common';

const ICON = 'imgs/actions/brightness/icon';

/**
 * A dial that raises or lowers several lights by the same amount, keeping the gaps between them.
 * Turn = 1% per click on every light, press = all on / off.
 */
@action({ UUID: 'com.beyondcow.neewerlite.lightcontrol.master' })
export class MasterDimControl extends SingletonAction<MasterSettings> {
    #sender = new BrightnessSender();
    /**
     * Per dial: the levels the lights had when the current turn began and how far it has moved.
     * Working from those, a light pinned at 1% or 100% gets its gap back when the dial reverses.
     */
    #turn = new Map<string, { base: Map<string, number>; delta: number; at: number }>();
    #shown = new Map<string, string>();
    #listening = false;

    override onWillAppear(ev: WillAppearEvent<MasterSettings>): void {
        if (!ev.action.isDial()) return;
        this.#render(ev.action, ev.payload.settings);
        if (!this.#listening) {
            this.#listening = true;
            onLightsUpdated(() => {
                for (const dial of this.actions) {
                    if (dial.isDial()) dial.getSettings().then((settings) => this.#render(dial, settings));
                }
            });
        }
    }

    override onDialRotate(ev: DialRotateEvent<MasterSettings>): void {
        const lights = connectedLights(ev.payload.settings.selectedLights);
        if (lights.length === 0) return this.#render(ev.action, ev.payload.settings);
        let turn = this.#turn.get(ev.action.id);
        const sameLights = turn && lights.length === turn.base.size && lights.every((l) => turn!.base.has(l.id));
        if (!turn || !sameLights || Date.now() - turn.at >= RECENT_MS) {
            turn = { base: new Map(lights.map((l) => [l.id, Number(l.brightness)])), delta: 0, at: 0 };
            this.#turn.set(ev.action.id, turn);
        }
        // Stop once every light is pinned at the same end; going further would only add dead travel.
        const bases = [...turn.base.values()];
        turn.delta = clamp(turn.delta + ev.payload.ticks, 1 - Math.max(...bases), 100 - Math.min(...bases));
        turn.at = Date.now();
        this.#sender.send(this.#levels(ev.action.id, lights));
        this.#render(ev.action, ev.payload.settings);
    }

    override onDialUp(ev: DialUpEvent<MasterSettings>): void {
        const lights = connectedLights(ev.payload.settings.selectedLights);
        if (lights.length === 0) return;
        toggleLights(
            lights.map((l) => l.id),
            !lights.some((l) => l.state == 1)
        ).catch((err) => streamDeck.logger.error('master: toggleLights failed:', err));
    }

    override onSendToPlugin(ev: SendToPluginEvent<JsonValue, MasterSettings>): void {
        answerDeviceList(ev, () => true);
    }

    #levels(context: string, lights: Light[]): Map<string, number> {
        const turn = this.#turn.get(context);
        const live = turn && Date.now() - turn.at < RECENT_MS ? turn : undefined;
        return new Map(
            lights.map((l) => {
                const base = live?.base.get(l.id);
                return [l.id, base === undefined ? Number(l.brightness) : clamp(base + live!.delta, 1, 100)];
            })
        );
    }

    #render(dial: DialAction<MasterSettings>, settings: MasterSettings): void {
        const lights = connectedLights(settings.selectedLights);
        const levels = [...this.#levels(dial.id, lights).values()];
        const low = Math.min(...levels);
        const high = Math.max(...levels);
        const text = levels.length === 0 ? '—' : low === high ? `${low}%` : `${low}–${high}%`;
        if (this.#shown.get(dial.id) === text) return;
        this.#shown.set(dial.id, text);
        dial.setFeedback({
            title: streamDeck.i18n.t('master') + (levels.length === 0 ? ' ⚠️' : ''),
            icon: ICON,
            value: text,
            indicator: {
                value: levels.length === 0 ? 0 : Math.round(levels.reduce((a, b) => a + b, 0) / levels.length),
            },
        });
    }
}

type MasterSettings = {
    selectedLights?: string[];
};
