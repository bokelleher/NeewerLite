import streamDeck, {
    action,
    SingletonAction,
    WillAppearEvent,
    type DidReceiveSettingsEvent,
    type JsonValue,
    type KeyAction,
    type KeyDownEvent,
    type SendToPluginEvent,
    type WillDisappearEvent,
} from '@elgato/streamdeck';
import type { Light } from '../sdpi';
import { currentLights, onLightsUpdated, toggleLights, type LightsSnapshot } from '../ipc';

/**
 * Shows one light's connection state, power and brightness on a key, refreshed
 * from the heartbeat. Pressing the key switches the light on or off.
 */
@action({ UUID: 'com.beyondcow.neewerlite.lightcontrol.status.key' })
export class StatusKeyControl extends SingletonAction<StatusSettings> {
    /** Last image drawn per action id, so the key is only redrawn on change. */
    private rendered = new Map<string, string>();
    private lightIds = new Map<string, string | undefined>();

    constructor() {
        super();
        onLightsUpdated((snapshot) => this.refreshAll(snapshot));
    }

    override onWillAppear(ev: WillAppearEvent<StatusSettings>): void {
        if (!ev.action.isKey()) return;
        this.lightIds.set(ev.action.id, ev.payload.settings.lightId);
        this.refresh(ev.action, currentLights());
    }

    override onWillDisappear(ev: WillDisappearEvent<StatusSettings>): void {
        this.rendered.delete(ev.action.id);
        this.lightIds.delete(ev.action.id);
    }

    override onDidReceiveSettings(ev: DidReceiveSettingsEvent<StatusSettings>): void {
        if (!ev.action.isKey()) return;
        this.lightIds.set(ev.action.id, ev.payload.settings.lightId);
        this.refresh(ev.action, currentLights());
    }

    override async onKeyDown(ev: KeyDownEvent<StatusSettings>): Promise<void> {
        const light = this.findLight(ev.payload.settings.lightId, currentLights());
        if (!light || light.state == -1) {
            await ev.action.showAlert();
            return;
        }
        try {
            await toggleLights([light.id], light.state != 1);
        } catch (err) {
            streamDeck.logger.error('toggleLights failed:', err);
            await ev.action.showAlert();
        }
    }

    override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, StatusSettings>): Promise<void> {
        if (ev.payload instanceof Object && 'event' in ev.payload && ev.payload.event === 'deviceList') {
            const { lights } = currentLights();
            streamDeck.ui.current?.sendToPropertyInspector({
                event: 'deviceList',
                items: lights.map((light) => ({ label: light.name, value: light.id })),
            });
        }
    }

    private refreshAll(snapshot: LightsSnapshot): void {
        for (const visible of this.actions) {
            if (visible.isKey()) this.refresh(visible, snapshot);
        }
    }

    private refresh(key: KeyAction<StatusSettings>, snapshot: LightsSnapshot): void {
        const image = statusImage(snapshot, this.findLight(this.lightIds.get(key.id), snapshot), this.lightIds.get(key.id));
        if (this.rendered.get(key.id) === image) return;
        this.rendered.set(key.id, image);
        key.setImage(image).catch((err) => streamDeck.logger.error('setImage failed:', err));
    }

    private findLight(lightId: string | undefined, snapshot: LightsSnapshot): Light | undefined {
        return lightId ? snapshot.lights.find((light) => light.id === lightId) : undefined;
    }
}

function escapeXml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Builds the key face as an SVG data URI. */
export function statusImage(snapshot: LightsSnapshot, light: Light | undefined, lightId: string | undefined): string {
    let color = '#8e8e93';
    let big = '';
    let small = '';
    let name = light?.name ?? '';
    if (!lightId) {
        big = '?';
        small = 'Pick a light';
    } else if (!snapshot.app_connected) {
        color = '#ff453a';
        big = '!';
        small = 'App offline';
    } else if (!light || light.state == -1) {
        color = '#ff453a';
        big = '✕';
        small = 'Disconnected';
    } else if (light.state == 1) {
        color = '#30d158';
        big = `${Math.round(Number(light.brightness))}%`;
        small = 'On';
    } else {
        big = `${Math.round(Number(light.brightness))}%`;
        small = 'Off';
    }
    if (name.length > 12) name = name.slice(0, 11) + '…';
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">` +
        `<rect width="144" height="144" rx="16" fill="#1c1c1e"/>` +
        `<rect x="6" y="6" width="132" height="132" rx="12" fill="none" stroke="${color}" stroke-width="6"/>` +
        `<text x="72" y="38" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="#ffffff">${escapeXml(name)}</text>` +
        `<text x="72" y="92" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="44" font-weight="bold" fill="${color}">${escapeXml(big)}</text>` +
        `<text x="72" y="124" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="#ffffff">${escapeXml(small)}</text>` +
        `</svg>`;
    return `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;
}

/**
 * Settings for {@link StatusKeyControl}.
 */
type StatusSettings = {
    lightId?: string;
};
