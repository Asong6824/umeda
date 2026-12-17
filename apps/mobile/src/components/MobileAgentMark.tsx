/**
 * MobileAgentMark —— Claude Code / Codex CLI 的 Agent 身份 mark。
 * 不用于 Anthropic / OpenAI provider 或模型品牌；后两者由 MobileProviderMark 负责。
 */
import Svg, { G, Path } from 'react-native-svg';

import { iconSize } from '@/theme';

import {
  CLAUDE_AGENT_PATH,
  CODEX_AGENT_FLOWER_PATH,
  CODEX_AGENT_PROMPT_PATH,
} from './vendorIconPaths';

// Brand geometry in the shared 24-unit viewBox, matching Desktop PiMark / CodexMark.
const PI_STROKE = 2.4;
const CODEX_PROMPT_STROKE = 0.5;
const CODEX_SMALL_STROKE = 2;
const CODEX_LARGE_STROKE = 1.6;

export interface MobileAgentMarkProps {
  agentKind: 'claude-code' | 'codex' | 'pi' | 'antigravity';
  color: string;
  size?: number;
}

/** 单色 CLI mark；颜色由宿主的主题 / 状态 token 决定。 */
export function MobileAgentMark({ agentKind, color, size = iconSize.sm }: MobileAgentMarkProps) {
  const codexStrokeWidth = size <= iconSize.sm ? CODEX_SMALL_STROKE : CODEX_LARGE_STROKE;
  return (
    <Svg accessible={false} height={size} viewBox="0 0 24 24" width={size}>
      {agentKind === 'antigravity' ? (
        <Path
          d="M19.94 20.59c1.09.82 2.73.27 1.23-1.23C16.67 15 17.62 3 12.03 3S7.39 15 2.89 19.36c-1.64 1.64.14 2.05 1.23 1.23c4.23-2.86 3.95-7.91 7.91-7.91s3.68 5.05 7.91 7.91z"
          fill={color}
        />
      ) : agentKind === 'pi' ? (
        // Keep all three strokes in one native path. Separate horizontal/vertical
        // paths have degenerate bounds and can disappear in the iOS SVG renderer.
        <Path
          d="M3.6 6.6h16.8 M8.4 6.6v11.8 M15.6 6.6v9.6c0 1.5.9 2.2 2.4 2.2"
          fill="none"
          stroke={color}
          strokeWidth={PI_STROKE}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : agentKind === 'codex' ? (
        <G transform="translate(12 12) scale(1.1) translate(-12 -12)">
          <Path
            d={`${CODEX_AGENT_FLOWER_PATH}z`}
            fill="none"
            stroke={color}
            strokeLinejoin="round"
            strokeWidth={codexStrokeWidth}
          />
          <Path
            d={CODEX_AGENT_PROMPT_PATH}
            fill={color}
            stroke={color}
            strokeLinejoin="round"
            strokeWidth={CODEX_PROMPT_STROKE}
          />
        </G>
      ) : (
        <Path clipRule="evenodd" d={CLAUDE_AGENT_PATH} fill={color} fillRule="evenodd" />
      )}
    </Svg>
  );
}
