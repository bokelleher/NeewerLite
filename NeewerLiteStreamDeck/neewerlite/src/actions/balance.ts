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
import { onLightsUpdated, toggleLights } from '../ipc';
import { answerDeviceList, BrightnessSender, clamp, connectedLights, RECENT_MS } from './common';

const ICON = 'imgs/actions/brightness/icon';

/**
 * A dial that shifts brightness between two lights (key / fill) while their sum stays the same.
 * Turn clockwise = 1% from light B to light A per click, press = even them out,
 * tap the strip = both on / off.
 */
@action({ UUID: 'com.beyondcow.neewerlite.lightcontrol.balance' })
export class BalanceControl extends SingletonAction<BalanceSettings> {
    #sender = new BrightnessSender();
    #sent = new Map<string, { a: number; b: number; at: number }>();
    #shown = new Map<string, string>();
    #listening = false;

    override onWillAppear(ev: WillAppearEvent<BalanceSettings>): void {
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

    override onDialRotate(ev: DialRotateEvent<BalanceSettings>): void {
        const pair = this.#pair(ev.payload.settings);
        if (!pair) return this.#render(ev.action, ev.payload.settings);
        const { a, b } = this.#levels(ev.action.id, pair);
        // Move only as far as both lights can go, so the sum never changes.
        const ticks = ev.payload.ticks;
        const shift = ticks > 0 ? Math.min(ticks, 100 - a, b) : -Math.min(-ticks, a, 100 - b);
        this.#set(ev.action, ev.payload.settings, pair, a + shift, b - shift);
    }

    override onDialUp(ev: DialUpEvent<BalanceSettings>): void {
        const pair = this.#pair(ev.payload.settings);
        if (!pair) return this.#render(ev.action, ev.payload.settings);
        const { a, b } = this.#levels(ev.action.id, pair);
        this.#set(ev.action, ev.payload.settings, pair, Math.ceil((a + b) / 2), Math.floor((a + b) / 2));
    }

    override onTouchTap(ev: TouchTapEvent<BalanceSettings>): void {
        const pair = this.#pair(ev.payload.settings);
        if (!pair) return;
        toggleLights(
            pair.map((l) => l.id),
            !pair.some((l) => l.state == 1)
        ).catch((err) => streamDeck.logger.error('balance: toggleLights failed:', err));
    }

    override onSendToPlugin(ev: SendToPluginEvent<JsonValue, BalanceSettings>): void {
        answerDeviceList(ev, () => true);
    }

    /** Both lights, connected and different, or undefined. */
    #pair(settings: BalanceSettings): [Light, Light] | undefined {
        if (!settings.lightA || !settings.lightB || settings.lightA === settings.lightB) return undefined;
        const found = connectedLights([settings.lightA, settings.lightB]);
        return found.length === 2 ? [found[0], found[1]] : undefined;
    }

    #levels(context: string, pair: [Light, Light]): { a: number; b: number } {
        const sent = this.#sent.get(context);
        if (sent && Date.now() - sent.at < RECENT_MS) return sent;
        return { a: clamp(Number(pair[0].brightness), 0, 100), b: clamp(Number(pair[1].brightness), 0, 100) };
    }

    #set(dial: DialAction<BalanceSettings>, settings: BalanceSettings, pair: [Light, Light], a: number, b: number) {
        this.#sent.set(dial.id, { a, b, at: Date.now() });
        this.#sender.send(
            new Map([
                [pair[0].id, a],
                [pair[1].id, b],
            ])
        );
        this.#render(dial, settings);
    }

    #render(dial: DialAction<BalanceSettings>, settings: BalanceSettings): void {
        const pair = this.#pair(settings);
        const levels = pair ? this.#levels(dial.id, pair) : undefined;
        const text = levels ? `${levels.a} : ${levels.b}` : '—';
        if (this.#shown.get(dial.id) === text) return;
        this.#shown.set(dial.id, text);
        const sum = levels ? levels.a + levels.b : 0;
        dial.setFeedback({
            title: streamDeck.i18n.t('balance') + (pair ? '' : ' ⚠️'),
            icon: ICON,
            value: text,
            indicator: { value: levels && sum > 0 ? Math.round((levels.a / sum) * 100) : 50 },
        });
    }
}

type BalanceSettings = {
    lightA?: string;
    lightB?: string;
};
