'use server';
// Language choice before login (login, register, MFA screens): a cookie, since there is no user yet.
// Signed-in users choose on My Account (stored on the user; the cookie follows so the login page matches).
import { cookies } from 'next/headers';
import { isLocale, LANG_COOKIE } from '@/lib/i18n';

export async function rememberLanguage(lang: unknown) {
  if (!isLocale(lang)) return;
  (await cookies()).set(LANG_COOKIE, lang, { path: '/', maxAge: 365 * 86400, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
}

export async function setLanguageAction(fd: FormData) {
  await rememberLanguage(fd.get('lang')); // setting a cookie in an action re-renders the page
}
