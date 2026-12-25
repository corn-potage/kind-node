import { style } from '@vanilla-extract/css';

export const container = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  width: 332,
  maxHeight: '55vh',
  overflowY: 'auto',
});

export const removeText = style({
  lineHeight: '18px',
  overflowWrap: 'anywhere',
});

export const storagePathList = style({
  marginTop: 4,
  paddingLeft: 20,
  overflowWrap: 'anywhere',
  whiteSpace: 'pre-wrap',
  userSelect: 'text',
});
