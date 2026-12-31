import streamDeck, {
    action,
    SingletonAction,
    WillAppearEvent,
    type JsonValue,
    type KeyDownEvent,
    type KeyUpEvent,
    type SendToPluginEvent,
    type WillDisappearEvent,
} from '@elgato/streamdeck';
import type { GlobalSettings } from '../sdpi';
import { currentLights, setLightsBrightness } from '../ipc';

/** How long a key must be held before it starts repeating. */
const HOLD_DELAY_MS = 400;
/** Time between steps while the key is held. */
const HOLD_INTERVAL_MS = 250;
/** How long a key's own last level is trusted over the heartbeat's. */
const RECENT_MS = 2500;
const TAP_STEP = 1;
const HOLD_STEP = 5;

@action({ UUID: 'com.beyondcow.neewerlite.lightcontrol.brightness.key' })
export class BrightnessKeyControl extends SingletonAction<CounterSettings> {
    /** Timers for keys that are currently held down, by action id. */
    private holds = new Map<string, { delay?: NodeJS.Timeout; repeat?: NodeJS.Timeout }>();
    /** Last level each key sent; the heartbeat can lag a quick run of taps by up to a second. */
    private recent = new Map<string, { level: number; at: number }>();

    override async onWillAppear(ev: WillAppearEvent<CounterSettings>): Promise<void> {
        if (!ev.action.isKey()) return;
        let settings = ev.payload.settings;
        if (settings.selectedLights == undefined) {
            settings.selectedLights = [];
        }
        ev.action.setSettings(settings);
    }

    override onWillDisappear(ev: WillDisappearEvent<CounterSettings>): void {
        this.stopHold(ev.action.id);
        this.recent.delete(ev.action.id);
    }

    override onKeyDown(ev: KeyDownEvent<CounterSettings>): Promise<void> | void {
        let settings = ev.payload.settings;
        if (!settings.selectedLights || settings.selectedLights.length <= 0) {
            streamDeck.logger.warn('No lights selected to toggle.');
            return;
        }
        const direction = settings.mode === 'up' ? 1 : settings.mode === 'down' ? -1 : 0;
        if (direction === 0) {
            this.send(settings.selectedLights, Number(settings.brightness));
            return;
        }

        // Tap moves one step; holding repeats in larger steps until release.
        const lights = settings.selectedLights;
        const recent = this.recent.get(ev.action.id);
        let level = recent && Date.now() - recent.at < RECENT_MS ? recent.level : this.currentBrightness(lights);
        const step = (amount: number) => {
            const next = Math.max(0, Math.min(100, level + direction * amount));
            if (next === level) return;
            level = next;
            this.recent.set(ev.action.id, { level, at: Date.now() });
            this.send(lights, level);
            ev.action.setTitle(`${level}%`);
        };
        step(TAP_STEP);

        this.stopHold(ev.action.id);
        const hold: { delay?: NodeJS.Timeout; repeat?: NodeJS.Timeout } = {};
        hold.delay = setTimeout(() => {
            hold.repeat = setInterval(() => step(HOLD_STEP), HOLD_INTERVAL_MS);
        }, HOLD_DELAY_MS);
        this.holds.set(ev.action.id, hold);
    }

    override onKeyUp(ev: KeyUpEvent<CounterSettings>): void {
        this.stopHold(ev.action.id);
    }

    private stopHold(actionId: string): void {
        const hold = this.holds.get(actionId);
        if (!hold) return;
        clearTimeout(hold.delay);
        clearInterval(hold.repeat);
        this.holds.delete(actionId);
    }

    /** Brightness of the first selected light that is connected. */
    private currentBrightness(selected: string[]): number {
        const { lights } = currentLights();
        const light = lights.find((l) => selected.includes(l.id) && l.state != -1);
        const value = Number(light?.brightness);
        return Number.isFinite(value) ? Math.round(value) : 50;
    }

    private send(lights: string[], brightness: number): void {
        setLightsBrightness(lights, brightness)
            .then((response) => {
                if (response.body && response.body.success) {
                    streamDeck.logger.info('Brightness set successfully:', response.body.switched);
                } else {
                    streamDeck.logger.warn('Failed to set Brightness lights:', response.body);
                }
            })
            .catch((err) => {
                streamDeck.logger.error('setLightsBrightness failed:', err);
            });
    }

    /**
     * Listen for messages from the property inspector.
     * @param ev Event information.
     */
    override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, CounterSettings>): Promise<void> {
        streamDeck.logger.debug('Received message from property inspector:', ev);
        // Check if the payload is requesting a data source, i.e. the structure is { event: string }
        if (ev.payload instanceof Object && 'event' in ev.payload && ev.payload.event === 'deviceList') {
            let { lights = [] } = await streamDeck.settings.getGlobalSettings<GlobalSettings>();
            let ui_lights = lights.map((light) => ({
                label: light.name,
                value: light.id,
                disabled: light.state == -1,
            }));
            streamDeck.logger.debug('Sending device list to property inspector:', ui_lights);
            streamDeck.ui.current?.sendToPropertyInspector({
                event: 'deviceList',
                items: ui_lights,
            });
        }
    }
}

/**
 * Settings for {@link BrightnessKeyControl}.
 */
type CounterSettings = {
    value: number;
    light: number;
    /** `set` (or unset) applies `brightness`; `up` and `down` step from the current level. */
    mode?: 'set' | 'up' | 'down';
    brightness: number;
    selectedLights: string[];
};
