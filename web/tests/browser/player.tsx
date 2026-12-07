import React from 'react';
import { createRoot } from 'react-dom/client';
import { Player } from '../../src/components/Player';
import '../../src/index.css';
const query = new URLSearchParams(location.search);
createRoot(document.getElementById('root')!).render(<Player
  type="movie" id={1} season={null} episode={null} hash="fixture" release={null}
  waitForRelease={false} title="Playback test" poster={null} backdrop={null}
  resume={Number(query.get('resume') || 0)} runtime={null} next={null}
  onNext={() => {}} onFail={message => console.error('PLAYER FAILURE', message)} onBack={() => {}}
/>);
