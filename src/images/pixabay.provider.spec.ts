import { isPixabayUrl, pixabayLang } from './pixabay.provider';

describe('isPixabayUrl', () => {
  it('accepts only https links on pixabay hosts', () => {
    expect(isPixabayUrl('https://pixabay.com/get/a.jpg')).toBe(true);
    expect(isPixabayUrl('https://cdn.pixabay.com/a.jpg')).toBe(true);
    expect(isPixabayUrl('http://pixabay.com/a.jpg')).toBe(false);
    expect(isPixabayUrl('https://evilpixabay.com/a.jpg')).toBe(false);
    expect(isPixabayUrl('https://pixabay.com.evil.test/a.jpg')).toBe(false);
    expect(isPixabayUrl('not a url')).toBe(false);
  });
});

describe('pixabayLang', () => {
  it('uses the language of a locale when Pixabay supports it, else English', () => {
    expect(pixabayLang('de-DE')).toBe('de');
    expect(pixabayLang('tlh')).toBe('en');
  });
});
