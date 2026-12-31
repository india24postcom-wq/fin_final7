import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { resolveContextualEpicLabel } from '../src/shared/mbRahasyaTypes';
import {
  classifyFinancialSentiment,
  detectSplitComparisonCard,
  extractBoldBeatHeadline,
  pickBeatVisualIcon,
} from '../src/shared/scriptMotionGraphics';
import {
  renderMbAnimatedIconCalloutPng,
  renderMbBoldTextBeatCardPng,
  renderMbBreakdownBackdropPng,
  renderMbOutroEndCardPng,
} from '../src/server/services/mb_visual_service';
import { resolveSignatureBrandTheme } from '../src/shared/brandThemeConfig';
import { alignCardBeatsToNumberCues } from '../src/server/engines/mb_video_renderer';
import {
  isCrisisTopicPolarity,
  renderThumbnailWithStyle52,
} from '../src/server/services/thumbnail_compositor';
import { renderUniqueArchetype52 } from '../src/server/services/thumbnail_archetypes_52';
import { THUMBNAIL_PALETTES, THUMBNAIL_STYLE_MAP } from '../src/shared/thumbnailStyles52';

const FLUX_DIR = path.resolve('storage/flux_generated');

function getAnySampleImage(): string {
  const files = fs
    .readdirSync(FLUX_DIR)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort();
  assert.ok(files.length >= 1, 'Expected at least 1 sample image in storage/flux_generated/');
  return path.join(FLUX_DIR, files[0]);
}

describe('Post-Audit Defect Remediation — Regression Tests', () => {
  it('routes epic=india contextual labels correctly without mislabeling macro finance as middle class', () => {
    assert.equal(resolveContextualEpicLabel('india', 'india_finance', 'hi'), 'भारत और अर्थव्यवस्था');
    assert.equal(resolveContextualEpicLabel('india', 'financial_history', 'hi'), 'भारत और अर्थव्यवस्था');
    assert.equal(resolveContextualEpicLabel('india', 'india_finance', 'hinglish'), 'India & Economy');
    assert.equal(resolveContextualEpicLabel('india', 'middle_class_money', 'hi'), 'भारत और मध्यम वर्ग');
    assert.equal(resolveContextualEpicLabel('india', 'hidden_money_truths', 'hinglish'), 'India & Middle Class');
    assert.equal(resolveContextualEpicLabel('crises', 'market_crashes', 'hi'), 'घोटाले, संकट और सिस्टम');
  });

  it('prevents sentence bleed onto neutral capital metrics and correctly catches Hindi crisis drops & deregulation reforms', () => {
    // Capital amount inside a broader collapse sentence must stay neutral in the tight clause window
    const capitalSent = classifyFinancialSentiment(
      'ट्रेडर ने भारी नुकसान किया जिससे बैंक डूबा, हालांकि उस समय बैंक की कुल £440M पूंजी सुरक्षित मानी जाती थी।',
      '£440M'
    );
    assert.equal(capitalSent, 'neutral', `Expected neutral sentiment for capital figure, got ${capitalSent}`);

    // Standalone capital stat must stay neutral
    assert.equal(classifyFinancialSentiment('£440M पूंजी', '£440M'), 'neutral');

    // Kobe earthquake drop must classify as loss and never pick upward green arrow
    const kobeText = '1995 का कोबे भूकंप आया, जिससे शेयर बाज़ार और गिरा और करोड़ों का नुकसान हुआ';
    assert.equal(classifyFinancialSentiment(kobeText, ''), 'loss');
    const kobeIcon = pickBeatVisualIcon(kobeText, 'loss', 'twist', 1);
    assert.notEqual(kobeIcon, 'profit_up');
    assert.ok(['loss_down', 'alert_shield'].includes(kobeIcon), `Expected loss/alert icon for Kobe crash, got ${kobeIcon}`);

    // License Raj abolition / deregulation reform must NOT be framed as a financial loss/crash
    const reformText = 'जुलाई 1991 में लाइसेंस राज समाप्त हो गया और आर्थिक सुधार शुरू हुए';
    assert.equal(classifyFinancialSentiment(reformText, '1991'), 'neutral');
    const reformIcon = pickBeatVisualIcon(reformText, 'neutral', 'twist', 2);
    assert.notEqual(reformIcon, 'loss_down');

    // extractBoldBeatHeadline must never end on a dangling Hindi connector word
    const headline = extractBoldBeatHeadline(
      '1991 में भारत का विदेशी मुद्रा भंडार सिर्फ तीन हफ्ते का बचा था और आर्थिक संकट गहराया।',
      '',
      1,
      4
    );
    assert.ok(headline.length > 0 && headline.length <= 78);
    assert.ok(!/(?:\s+(?:और|कि|तो|या|तथा))$/iu.test(headline), `Headline ended with dangling connector: "${headline}"`);
  });

  it('keeps neutral comparison sides neutral in detectSplitComparisonCard', () => {
    const card = detectSplitComparisonCard({
      scene: {
        label: 'पूंजी बनाम नुकसान',
        role: 'twist',
        narrationLine: 'तुलना करें: बैंक की कुल £440M पूंजी बनाम £827M का भारी नुकसान',
        onScreenCaption: 'तुलना करें: बैंक की कुल £440M पूंजी बनाम £827M का भारी नुकसान',
      },
      text: 'तुलना करें: बैंक की कुल £440M पूंजी बनाम £827M का भारी नुकसान',
      startSec: 1.0,
      endSec: 8.0,
      numberEvents: [
        {
          id: 'n1',
          rawText: '£440M',
          displayValue: '£440M',
          contextLabel: 'बैंक की कुल £440M पूंजी',
          sentiment: 'neutral',
          sentimentTag: 'DATA',
          triggerSec: 2.0,
          durationSec: 2.5,
          charIndex: 10,
          sfxKind: 'number_pop',
        },
        {
          id: 'n2',
          rawText: '£827M',
          displayValue: '£827M',
          contextLabel: '£827M का भारी नुकसान',
          sentiment: 'loss',
          sentimentTag: 'LOSS',
          triggerSec: 5.0,
          durationSec: 2.5,
          charIndex: 35,
          sfxKind: 'loss_thud',
        },
      ],
      isHindi: true,
    });
    assert.ok(card, 'Expected split comparison card to be detected');
    assert.equal(card.left.sentiment, 'neutral', 'Left capital figure should remain neutral');
    assert.equal(card.right.sentiment, 'loss', 'Right loss figure should remain loss');
  });

  it('renders Devanagari cards, breakdown backdrops, icon callouts, and high-contrast outro disclaimers cleanly', async () => {
    const brand = resolveSignatureBrandTheme('obsidian_gold');

    const boldPng = await renderMbBoldTextBeatCardPng({
      headline: '1991 के संकट में भारत को अपना 46.9 टन सोना विदेश गिरवी रखना पड़ा था',
      subLabel: 'भारत और अर्थव्यवस्था',
      highlightWords: ['46.9', 'सोना', '1991'],
      brandTheme: brand,
      frameMode: 'polaroid_archive',
      width: 1280,
      height: 720,
    });
    const boldMeta = await sharp(boldPng).metadata();
    assert.equal(boldMeta.width, 1280);
    assert.equal(boldMeta.height, 720);

    const iconPng = await renderMbAnimatedIconCalloutPng({
      icon: 'bank_vault',
      headline: 'बैंक की कुल पूंजी और भंडार',
      statLabel: '£440M पूंजी',
      sentiment: 'neutral',
      brandTheme: brand,
      frameMode: 'full_bleed',
      width: 1280,
      height: 720,
    });
    const iconMeta = await sharp(iconPng).metadata();
    assert.equal(iconMeta.width, 1280);
    assert.equal(iconMeta.height, 720);

    // Breakdown backdrop with overlapping label & subLabel should render cleanly without failure
    const bdPng = await renderMbBreakdownBackdropPng({
      brandTheme: brand,
      width: 1280,
      height: 720,
      label: '46.9 टन सोना गिरवी — 40 करोड़ डॉलर',
      subLabel: '46.9 टन सोना गिरवी',
      assetType: 'data_card',
    });
    const bdMeta = await sharp(bdPng).metadata();
    assert.equal(bdMeta.width, 1280);
    assert.equal(bdMeta.height, 720);

    // Outro disclaimer end card at 720p must produce crisp full-frame PNG
    const outroPng = await renderMbOutroEndCardPng({
      ctaLine: 'पूरी कहानी और विश्लेषण के लिए सब्सक्राइब करें',
      disclaimer: 'यह वीडियो केवल ऐतिहासिक और शैक्षिक विश्लेषण के लिए है।',
      epic: 'crises',
      themeId: 'crisis_crimson',
      language: 'hi',
      width: 1280,
      height: 720,
    });
    const outroMeta = await sharp(outroPng).metadata();
    assert.equal(outroMeta.width, 1280);
    assert.equal(outroMeta.height, 720);
  });

  it('detects crisis polarity in Hindi/English and emits downward crash graphics on thumbnail archetypes', async () => {
    assert.equal(isCrisisTopicPolarity('1991 संकट: 46.9 टन सोना गिरवी'), true);
    assert.equal(isCrisisTopicPolarity('एक अकेले ट्रेडर ने 233 साल पुराना बैंक कैसे डुबोया'), true);
    assert.equal(isCrisisTopicPolarity('10 साल में कंपनी की कमाई दोगुनी कैसे हुई'), false);

    const noopHelpers = {
      escapeXml: (s: string) => s,
      rgba: (hex: string, a: number) => `${hex}/${a}`,
      estimateGlyphUnits: (s: string) => Math.max(1, s.length * 0.7),
      fitFontSize: (_lines: string[], _maxW: number, ideal: number) => ideal,
      buildBrushPolygonPath: () => 'M0,0 L10,0 L10,10 Z',
      buildBurstRaysSvg: () => '',
      buildTrendArrowSvg: (_x: number, _y: number, _w: number, _h: number, color: string, up?: boolean) =>
        `<arrow color="${color}" up="${Boolean(up)}" />`,
      buildExplainerIconStrip: () => '',
      buildSculptedHeadlineSvg: () => ({ svg: '', box: { x: 0, y: 0, w: 100, h: 100 } }),
      buildBrushEditorialOverlay: (p: { isCrisisTopic?: boolean }) => ({
        svg: `<brush crisis="${Boolean(p.isCrisisTopic)}" />`,
        textBox: { x: 0, y: 0, w: 100, h: 100 },
      }),
    };

    const trendStyle = THUMBNAIL_STYLE_MAP.h48_trend_curve_glow;
    const trendPal = THUMBNAIL_PALETTES[trendStyle.paletteId];
    const crisisCurve = renderUniqueArchetype52(
      {
        style: trendStyle,
        palette: trendPal,
        lines: ['46.9 टन सोना', 'गिरवी संकट'],
        fontFamily: 'Noto Sans Devanagari',
        heroNumber: '46.9',
        shortYear: '1991',
        defs: '',
        isCrisisTopic: true,
      },
      noopHelpers
    );
    assert.ok(crisisCurve.svg.includes('#DC2626') && crisisCurve.svg.includes('1175,635'), 'Crisis trend_curve_glow must draw falling crimson curve to bottom-right');
    assert.ok(!crisisCurve.svg.includes('1175,152'), 'Crisis trend_curve_glow must not draw rising top-right endpoint');

    const growthCurve = renderUniqueArchetype52(
      {
        style: trendStyle,
        palette: trendPal,
        lines: ['मुनाफ़ा 500%', 'बढ़ा'],
        fontFamily: 'Noto Sans Devanagari',
        heroNumber: '500%',
        shortYear: '2024',
        defs: '',
        isCrisisTopic: false,
      },
      noopHelpers
    );
    assert.ok(growthCurve.svg.includes('1175,152'), 'Non-crisis trend_curve_glow must preserve rising curve');

    const diagStyle = THUMBNAIL_STYLE_MAP.b09_diagonal_fracture;
    const diagPal = THUMBNAIL_PALETTES[diagStyle.paletteId];
    const crisisArrow = renderUniqueArchetype52(
      {
        style: diagStyle,
        palette: diagPal,
        lines: ['233 साल पुराना', 'बैंक कैसे डूबा'],
        fontFamily: 'Noto Sans Devanagari',
        heroNumber: '233',
        shortYear: '1995',
        defs: '',
        isCrisisTopic: true,
      },
      noopHelpers
    );
    assert.ok(crisisArrow.svg.includes('up="false"') && crisisArrow.svg.includes('#EF4444'), 'Crisis diagonal_fracture must draw downward crimson arrow');

    const sampleImg = getAnySampleImage();
    const cover = await renderThumbnailWithStyle52({
      assetPath: sampleImg,
      headline: '233 साल पुराना बैंक कैसे डूबा',
      storyTitle: '1995 Barings Bank Collapse',
      styleId: 'h48_trend_curve_glow',
      yearTag: '1995',
      hookMood: 'twist',
    });
    const meta = await sharp(cover.jpegBuffer).metadata();
    assert.equal(meta.width, 1280);
    assert.equal(meta.height, 720);
  });

  it('defers SVG data/ledger card beats to the spoken beat covering their numeric figure (anti-spoiler alignment)', () => {
    const allocated = [
      { id: 'c1', assetType: 'data_card' as const, onScreenDelta: 'नुकसान — £850M' },
      { id: 'b1', assetType: 'broll_ai' as const },
      { id: 'b2', assetType: 'broll_ai' as const },
    ];
    const beats = [
      { startFrame: 0, endFrame: 90 },   // 0..3s
      { startFrame: 90, endFrame: 180 }, // 3..6s
      { startFrame: 180, endFrame: 270 }, // 6..9s
    ];
    const aligned = alignCardBeatsToNumberCues(
      allocated,
      beats,
      [{ triggerSec: 7.1, displayValue: '£850M' }],
      30
    );
    assert.equal(aligned[0].assetType, 'broll_ai', 'Beat 0 must not spoil Beat 2 metric early');
    assert.equal(aligned[2].assetType, 'data_card', 'Data card should swap onto Beat 2 where £850M is spoken');
  });
});
