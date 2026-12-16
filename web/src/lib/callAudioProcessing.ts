type AudioPreferences = {
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
};

export function callAudioProcessing(
  usingHeadphones: boolean,
  preferences?: AudioPreferences | null,
) {
  return {
    echoCancellation: !usingHeadphones,
    noiseSuppression: preferences?.noiseSuppression === true,
    autoGainControl: preferences?.autoGainControl === true,
  };
}

export function matchesAudioProcessing(
  settings: MediaTrackSettings,
  requested: ReturnType<typeof callAudioProcessing>,
) {
  return (
    settings.echoCancellation === requested.echoCancellation &&
    settings.noiseSuppression === requested.noiseSuppression &&
    settings.autoGainControl === requested.autoGainControl
  );
}
