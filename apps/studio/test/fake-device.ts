// A device session in memory, for tests of the server. No adb anywhere.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { DeviceInfo, DeviceSnapshot, OpenOptions } from '@ariadne/core';
import type { DeviceLike } from '../src/server/state.ts';

export const PHONE = 'phone-1:5555';

export const phone = (id: string): DeviceInfo => ({ id, name: id, platform: 'android', kind: 'emulator', booted: true });

export class FakeDevice implements DeviceLike {
  target: { deviceId: string; appId: string } | undefined;
  calls: string[] = [];
  devices: DeviceInfo[] = [phone(PHONE)];
  get isOpen() { return this.target !== undefined; }
  get deviceId() { return this.target?.deviceId; }
  get appId() { return this.target?.appId; }
  async listDevices() {
    this.calls.push('listDevices');
    return this.devices;
  }
  async open(options: OpenOptions) {
    this.calls.push('open');
    this.target = { deviceId: options.deviceId, appId: options.appId };
  }
  async snapshot(): Promise<DeviceSnapshot> {
    return { nodes: [], viewport: { width: 1080, height: 2400 }, takenAt: new Date().toISOString() };
  }
  async capture(screenshotPath: string) {
    await mkdir(dirname(screenshotPath), { recursive: true });
    await writeFile(screenshotPath, new Uint8Array());
    return { ...(await this.snapshot()), screenshotPath };
  }
  async back() { this.calls.push('back'); }
  async close() {
    this.calls.push('close');
    this.target = undefined;
  }
  async tapAt() {}
  async typeText() {}
  async scroll() {}
  async replayFlow() { return { replayed: 0 }; }
  async relaunchApp() {}
  async openLink() {}
  async hideKeyboard() {}
  async longPressAt() {}
  async doubleTapAt() {}
  async swipe() {}
  async pinch() {}
  async pressKey() {}
  async setOrientation() {}
}
