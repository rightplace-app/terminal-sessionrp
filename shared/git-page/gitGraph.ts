export interface GraphNode {
  lane: number;
  color: number;
  lines: GraphLine[];
  maxLane: number;
}

export interface GraphLine {
  fromLane: number;
  toLane: number;
  color: number;
}

const MAX_LANES = 10;

interface CommitInput {
  hash: string;
  parentHashes: string[];
}

export function computeGraph(commits: CommitInput[]): GraphNode[] {
  const activeLanes: (string | null)[] = [];
  const laneColors: number[] = [];
  let nextColor = 0;
  const nodes: GraphNode[] = [];

  for (const commit of commits) {
    // 1. Find which lane this commit occupies
    let lane = activeLanes.indexOf(commit.hash);
    let color: number;

    if (lane === -1) {
      // New lane — find first free slot or append
      lane = activeLanes.indexOf(null);
      if (lane === -1) {
        lane = Math.min(activeLanes.length, MAX_LANES - 1);
        if (lane === activeLanes.length) {
          activeLanes.push(null);
          laneColors.push(0);
        }
      }
      color = nextColor++;
      laneColors[lane] = color;
    } else {
      color = laneColors[lane];
    }

    // This lane is now occupied by this commit (clear the expectation)
    activeLanes[lane] = null;

    const lines: GraphLine[] = [];

    // 2. Process parents
    if (commit.parentHashes.length === 0) {
      // Root commit — lane freed (already set to null above)
    } else {
      // First parent — continues in the same lane
      const firstParent = commit.parentHashes[0];
      activeLanes[lane] = firstParent;

      // Deduplicate: if firstParent was already expected in another lane
      // (convergent branches), free the duplicate lane
      for (let i = 0; i < activeLanes.length; i++) {
        if (i !== lane && activeLanes[i] === firstParent) {
          lines.push({ fromLane: i, toLane: lane, color: laneColors[i] });
          activeLanes[i] = null;
        }
      }

      // Second+ parents (merges, including octopus)
      for (let p = 1; p < commit.parentHashes.length; p++) {
        const parentHash = commit.parentHashes[p];
        const existingLane = activeLanes.indexOf(parentHash);

        if (existingLane !== -1) {
          // Parent already tracked — merge line converges
          lines.push({ fromLane: existingLane, toLane: lane, color: laneColors[existingLane] });
          activeLanes[existingLane] = null;
        } else {
          // Open a new lane for this parent
          let newLane = activeLanes.indexOf(null);
          if (newLane === -1) {
            newLane = Math.min(activeLanes.length, MAX_LANES - 1);
            if (newLane === activeLanes.length) {
              activeLanes.push(null);
              laneColors.push(0);
            }
          }
          const parentColor = nextColor++;
          laneColors[newLane] = parentColor;
          activeLanes[newLane] = parentHash;
          lines.push({ fromLane: lane, toLane: newLane, color: parentColor });
        }
      }
    }

    // 3. Build vertical continuation lines for all active lanes
    for (let i = 0; i < activeLanes.length; i++) {
      if (activeLanes[i] !== null && i !== lane) {
        lines.push({ fromLane: i, toLane: i, color: laneColors[i] });
      }
    }
    // The current lane's continuation (if it has a first parent)
    if (commit.parentHashes.length > 0) {
      lines.push({ fromLane: lane, toLane: lane, color });
    }

    // 4. Collapse trailing empty lanes
    while (activeLanes.length > 0 && activeLanes[activeLanes.length - 1] === null) {
      activeLanes.pop();
      laneColors.pop();
    }

    nodes.push({
      lane,
      color,
      lines,
      maxLane: Math.max(0, activeLanes.length - 1),
    });
  }

  return nodes;
}
