/**
 * Everything of E13 People that sits on the canvas, in one layer above it (under the islands): pins and their thread,
 * teammates' selections, off-screen markers and the host's cards for guest runs. Mounted once by the editor.
 */
import "./people.css";
import { CommentPins } from "./CommentPins.js";
import { InlineComment } from "./InlineComment.js";
import { GuestApprovals, useGuestFeed } from "./guests.js";
import { PeerMarkers, PeerSelections, useShareWhere } from "./PeerLayer.js";
import { useThreadsFeed } from "./threads.js";

export function PeopleLayer() {
  useThreadsFeed();
  useGuestFeed();
  useShareWhere();
  return (
    <div className="ed-ppl" data-testid="people-layer">
      <PeerSelections />
      <CommentPins />
      <InlineComment />
      <PeerMarkers />
      <GuestApprovals />
    </div>
  );
}
