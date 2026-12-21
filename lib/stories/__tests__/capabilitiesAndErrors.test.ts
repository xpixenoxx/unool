import { describe, it, expect } from 'vitest';
import { createEmptyStorySlide } from '../schemas';
import {
  isMetaFetchablePublicUrl,
  validateFacebookStoryDestination,
  validateInstagramStoryDestination,
  validateStorySlideForDestination,
  type ConnectionCapabilityInput,
} from '../capabilities';
import { isPermanentStoryErrorCode, redactSecrets, sanitizeMetaError } from '../metaErrors';

const igBusinessConn: ConnectionCapabilityInput = {
  id: '11111111-1111-1111-1111-111111111111',
  platform: 'instagram',
  status: 'connected',
  username: 'creator_ig',
  scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
  metadata: { auth_method: 'instagram_login', account_type: 'BUSINESS' },
};

const fbPageConn: ConnectionCapabilityInput = {
  id: '33333333-3333-3333-3333-333333333333',
  platform: 'facebook',
  status: 'connected',
  displayName: 'Unool Brand Page',
  scopes: ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement'],
  metadata: { auth_method: 'facebook_login', page_id: '999000111', page_name: 'Unool Brand Page' },
};

describe('Destination Capability Checks', () => {
  it('accepts valid rendered JPEG Story on Instagram Business and Facebook Page', () => {
    const slide = createEmptyStorySlide(0);
    slide.renderedUrl = 'https://media.unool.co/stories/slide1.jpg';
    slide.renderedMimeType = 'image/jpeg';
    slide.sourceMediaType = 'image';

    const ig = validateInstagramStoryDestination(igBusinessConn, [slide]);
    const fb = validateFacebookStoryDestination(fbPageConn, [slide]);
    expect(ig.eligible).toBe(true);
    expect(fb.eligible).toBe(true);
  });

  it('rejects Personal Instagram accounts and missing Facebook pages_manage_posts scope', () => {
    const slide = createEmptyStorySlide(0);
    slide.renderedUrl = 'https://media.unool.co/stories/slide1.jpg';
    slide.renderedMimeType = 'image/jpeg';

    const personal = validateInstagramStoryDestination(
      { ...igBusinessConn, metadata: { account_type: 'PERSONAL' } },
      [slide]
    );
    expect(personal.eligible).toBe(false);
    expect(personal.issues.some((i) => i.code === 'ACCOUNT_INELIGIBLE')).toBe(true);

    const fbNoPerm = validateFacebookStoryDestination(
      { ...fbPageConn, scopes: ['pages_show_list'] },
      [slide]
    );
    expect(fbNoPerm.eligible).toBe(false);
    expect(fbNoPerm.issues.some((i) => i.code === 'PERMISSION_DENIED')).toBe(true);
  });

  it('rejects static image + audio when not rendered as video, and unconfirmed audio rights', () => {
    const slide = createEmptyStorySlide(0);
    slide.sourceMediaType = 'image';
    slide.sourceMediaUrl = 'https://media.unool.co/stories/photo.jpg';
    slide.audioConfig = {
      sourceType: 'user_upload',
      url: 'https://media.unool.co/stories/song.mp3',
      filename: 'song.mp3',
      mimeType: 'audio/mpeg',
      trimStartSec: 0,
      startOffsetSec: 0,
      musicVolume: 0.8,
      originalVideoVolume: 1,
      fadeInSec: 0.2,
      fadeOutSec: 0.5,
      rightsConfirmed: false,
    };

    const res = validateStorySlideForDestination(slide, 'instagram_story');
    expect(res.issues.some((i) => i.code === 'AUDIO_RIGHTS_UNCONFIRMED')).toBe(true);
    expect(res.issues.some((i) => i.code === 'AUDIO_REQUIRES_VIDEO_RENDER')).toBe(true);
  });

  it('flags WebM videos, localhost URLs, and unsupported native stickers', () => {
    expect(isMetaFetchablePublicUrl('http://localhost:3000/test.mp4')).toBe(false);
    expect(isMetaFetchablePublicUrl('data:image/jpeg;base64,abc')).toBe(false);
    expect(isMetaFetchablePublicUrl('https://media.unool.co/stories/out.mp4')).toBe(true);

    const slide = createEmptyStorySlide(0);
    slide.renderedUrl = 'https://media.unool.co/stories/out.webm';
    slide.renderedMimeType = 'video/webm';
    slide.nativeFeatureIntent = ['poll_sticker'];

    const res = validateStorySlideForDestination(slide, 'instagram_story');
    expect(res.issues.some((i) => i.code === 'MEDIA_FORMAT_INVALID')).toBe(true);
    expect(res.issues.some((i) => i.code === 'NATIVE_STICKER_UNSUPPORTED')).toBe(true);
  });
});

describe('Meta Error Sanitization & Secret Redaction', () => {
  it('never leaks raw access tokens or Authorization headers', () => {
    const cleaned = redactSecrets(
      'Failed calling https://graph.facebook.com/v21.0/me?access_token=EAASECRETTOKEN1234567890&foo=bar Bearer IGAA_SECRET_TOKEN_1234567890'
    );
    expect(cleaned).not.toContain('EAASECRETTOKEN');
    expect(cleaned).not.toContain('IGAA_SECRET_TOKEN');
    expect(cleaned).toContain('[REDACTED]');
  });

  it('classifies permanent vs retryable Meta errors accurately', () => {
    const expired = sanitizeMetaError('{"error":{"code":190,"message":"Session has expired"}}');
    expect(expired.code).toBe('TOKEN_EXPIRED');
    expect(expired.retryable).toBe(false);
    expect(isPermanentStoryErrorCode(expired.code)).toBe(true);

    const rate = sanitizeMetaError('{"error":{"code":17,"message":"User request limit reached"}}');
    expect(rate.code).toBe('META_RATE_LIMITED');
    expect(rate.retryable).toBe(true);
  });
});
