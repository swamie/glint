#!/usr/bin/env node
'use strict';
require('../tlc')({
  name: 'Replay buffer model',
  dir: __dirname,
  spec: 'ReplayBuffer',
  skill: 'verify-replay-buffer',
  quick: { MaxGops: 3 },
  bug: (b) => `"${b || 'none'}"`,
  mutants: {
    publish_before_write: ['ClipGetsItsOwnPicture', 'DiskGopsHoldTheirBytes'],
    delete_on_rollover: ['ClipGetsItsOwnPicture', 'DiskGopsHoldTheirBytes'],
    reserve_no_advance: ['ClipGetsItsOwnPicture', 'DiskGopsHoldTheirBytes'],
    clip_no_hold: ['ClipGetsItsOwnPicture', 'DiskGopsHoldTheirBytes'],
    drops_before_read: ['ClipGetsItsOwnPicture', 'DiskGopsHoldTheirBytes'],
    evict_wrong_counter: ['CountersMatch'],
    evict_keeps_ramstart: ['DiskPrefix'],
    report_by_index: ['ClipGetsItsOwnPicture', 'DiskGopsHoldTheirBytes'],
    clear_keeps_open: ['CountersMatch'],
  },
});
