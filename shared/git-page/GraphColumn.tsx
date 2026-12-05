import React from "react";
import type { GraphNode } from "./gitGraph";

const GRAPH_COLORS = [
  '#4EC9B0', // teal
  '#569CD6', // blue
  '#CE9178', // orange
  '#C586C0', // purple
  '#DCDCAA', // yellow
  '#9CDCFE', // light blue
  '#F44747', // red
  '#B5CEA8', // green
];

const LANE_WIDTH = 12;
const DOT_RADIUS = 3;
const LINE_WIDTH = 1.5;
const ROW_HEIGHT = 36;

function getColor(index: number): string {
  return GRAPH_COLORS[index % GRAPH_COLORS.length];
}

export const GraphColumn = React.memo(function GraphColumn({
  node,
  globalMaxLane,
}: {
  node: GraphNode;
  globalMaxLane: number;
}) {
  const width = (globalMaxLane + 1) * LANE_WIDTH + 4;
  const cx = node.lane * LANE_WIDTH + LANE_WIDTH / 2;
  const cy = ROW_HEIGHT / 2;

  return (
    <svg
      className="graph-column shrink-0"
      width={width}
      height={ROW_HEIGHT}
      style={{ minWidth: width }}
    >
      {node.lines.map((line, i) => {
        const x1 = line.fromLane * LANE_WIDTH + LANE_WIDTH / 2;
        const x2 = line.toLane * LANE_WIDTH + LANE_WIDTH / 2;
        const color = getColor(line.color);

        if (x1 === x2) {
          return (
            <line
              key={i}
              x1={x1}
              y1={0}
              x2={x2}
              y2={ROW_HEIGHT}
              stroke={color}
              strokeWidth={LINE_WIDTH}
            />
          );
        }

        // Smooth merge/branch curve — two arcs joined at the midpoint
        // First half goes vertical from x1, second half arrives vertical at x2
        const midY = ROW_HEIGHT / 2;
        return (
          <path
            key={i}
            d={`M ${x1},0 C ${x1},${midY} ${x2},${midY} ${x2},${ROW_HEIGHT}`}
            stroke={color}
            strokeWidth={LINE_WIDTH}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        );
      })}

      <circle
        cx={cx}
        cy={cy}
        r={DOT_RADIUS}
        fill={getColor(node.color)}
      />
    </svg>
  );
});

export { ROW_HEIGHT as GRAPH_ROW_HEIGHT };
