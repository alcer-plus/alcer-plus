import { Capacitor } from '@capacitor/core';

export const IS_NATIVE_APP = Capacitor.isNativePlatform();

// En web usa rutas relativas; en APK (Capacitor) apunta a la URL pública HTTPS de Netlify
export const API_BASE = IS_NATIVE_APP
  ? (import.meta.env.VITE_API_BASE_URL || 'https://alcer-plus.netlify.app').replace(/\/$/, '')
  : '';

export const NATIVE_REDIRECT_URL = 'com.alcer.plus://auth-callback';
