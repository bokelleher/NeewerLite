import streamDeck, { action, SingletonAction, WillAppearEvent, type KeyDownEvent } from '@elgato/streamdeck';
import { currentLights, setLightsCCT, setLightsHST, toggleLights } from '../ipc';

/**
 * Applies one saved look to every connected light with a single press.
 * Lights are resolved at press time, so newly added lights are included.
 */
@action({ UUID: 'com.beyondcow.neewerlite.lightcontrol.preset.key' })
export class PresetKeyControl extends SingletonAction<PresetSettings> {
    override async onWillAppear(ev: WillAppearEvent<PresetSettings>): Promise<void> {
        if (!ev.action.isKey()) return;
        let settings = ev.payload.settings;
        settings.mode ??= 'cct';
        settings.brightness ??= 20;
        settings.temperature ??= 56;
        settings.saturation ??= 100;
        settings.color ??= '#ff0000';
        ev.action.setSettings(settings);
    }

    override async onKeyDown(ev: KeyDownEvent<PresetSettings>): Promise<void> {
        const settings = ev.payload.settings;
        const { lights, app_connected } = currentLights();
        const connected = lights.filter((light) => light.state != -1);
        // A colour preset can only go to lights that have RGB.
        const targets = settings.mode === 'color' ? connected.filter((light) => light.supportRGB == 1) : connected;
        if (!app_connected || targets.length === 0) {
            streamDeck.logger.warn('Preset: no connected lights to set.');
            await ev.action.showAlert();
            return;
        }
        const ids = targets.map((light) => light.id);
        try {
            const off = targets.filter((light) => light.state == 0).map((light) => light.id);
            if (off.length > 0) {
                await toggleLights(off, true);
            }
            const response =
                settings.mode === 'color'
                    ? await setLightsHST(
                          ids,
                          Number(settings.brightness),
                          Number(settings.saturation),
                          String(settings.color).replace('#', '')
                      )
                    : await setLightsCCT(ids, Number(settings.brightness), Number(settings.temperature));
            if (response.body && response.body.success) {
                streamDeck.logger.info('Preset applied:', response.body.switched);
                await ev.action.showOk();
            } else {
                streamDeck.logger.warn('Failed to apply preset:', response.body);
                await ev.action.showAlert();
            }
        } catch (err) {
            streamDeck.logger.error('Preset failed:', err);
            await ev.action.showAlert();
        }
    }
}

/**
 * Settings for {@link PresetKeyControl}.
 */
type PresetSettings = {
    mode?: 'cct' | 'color';
    brightness?: number;
    /** In hundreds of kelvin, as the app expects (56 = 5600K). */
    temperature?: number;
    saturation?: number;
    color?: string;
};
