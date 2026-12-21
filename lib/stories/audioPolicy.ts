/**
 * Audio Feature Policy Matrix — Option A (user-uploaded audio embedded into rendered video).
 *
 * Unool uses user-uploaded audio mixed client-side into the final video file prior to
 * upload, requiring no Meta OAuth changes and no linked Facebook Page for Instagram-only users.
 */

export type AudioFormatKey =
  | 'instagram_reel'
  | 'instagram_story_video'
  | 'instagram_story_image'
  | 'instagram_image_post'
  | 'instagram_carousel'
  | 'facebook_story_video'
  | 'facebook_story_image'
  | 'facebook_video_reel'
  | 'facebook_image_post';

export interface FormatAudioCapability {
  format: AudioFormatKey;
  userUploadSupported: boolean;
  requiresVideoConversion: boolean;
  userUploadNote: string;
}

export const AUDIO_FEATURE_MATRIX: Record<AudioFormatKey, FormatAudioCapability> = {
  instagram_reel: {
    format: 'instagram_reel',
    userUploadSupported: true,
    requiresVideoConversion: false,
    userUploadNote: 'Mix your uploaded audio into the video before publishing. Rights confirmation required.',
  },
  instagram_story_video: {
    format: 'instagram_story_video',
    userUploadSupported: true,
    requiresVideoConversion: false,
    userUploadNote: 'Audio is embedded into the rendered Story video file before upload to Meta.',
  },
  instagram_story_image: {
    format: 'instagram_story_image',
    userUploadSupported: true,
    requiresVideoConversion: true,
    userUploadNote:
      'Static images cannot carry a separate audio track. Unool will render this image into a video Story with your audio embedded.',
  },
  instagram_image_post: {
    format: 'instagram_image_post',
    userUploadSupported: false,
    requiresVideoConversion: false,
    userUploadNote: 'Instagram image posts do not support a separate audio track.',
  },
  instagram_carousel: {
    format: 'instagram_carousel',
    userUploadSupported: false,
    requiresVideoConversion: false,
    userUploadNote: 'Instagram carousels do not support a separate audio track via the publishing API.',
  },
  facebook_story_video: {
    format: 'facebook_story_video',
    userUploadSupported: true,
    requiresVideoConversion: false,
    userUploadNote: 'Audio is embedded into the rendered Story video file before upload to Facebook.',
  },
  facebook_story_image: {
    format: 'facebook_story_image',
    userUploadSupported: true,
    requiresVideoConversion: true,
    userUploadNote:
      'Static images cannot carry a separate audio track. Unool will render this image into a video Story with your audio embedded.',
  },
  facebook_video_reel: {
    format: 'facebook_video_reel',
    userUploadSupported: true,
    requiresVideoConversion: false,
    userUploadNote: 'Embed your uploaded audio directly into the video file before publishing.',
  },
  facebook_image_post: {
    format: 'facebook_image_post',
    userUploadSupported: false,
    requiresVideoConversion: false,
    userUploadNote: 'Facebook image posts do not support a separate audio track.',
  },
};

export function getAudioCapabilitiesForFormat(format: AudioFormatKey): FormatAudioCapability {
  return AUDIO_FEATURE_MATRIX[format];
}

export function getStoryAudioFormatKey(
  destination: 'instagram_story' | 'facebook_story',
  mediaType: 'image' | 'video' | 'none'
): AudioFormatKey {
  if (destination === 'instagram_story') {
    return mediaType === 'video' ? 'instagram_story_video' : 'instagram_story_image';
  }
  return mediaType === 'video' ? 'facebook_story_video' : 'facebook_story_image';
}
