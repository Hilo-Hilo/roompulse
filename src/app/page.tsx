import { connection } from "next/server";
import { getJevMode } from "@/lib/jev-adapter";
import RoomPulseApp from "./RoomPulseApp";

export default async function Page() {
  await connection();
  return (
    <RoomPulseApp
      jevMode={getJevMode()}
      jevReviewGateEnabled={process.env.ROOMPULSE_JEV_REVIEW_GATE !== "0"}
    />
  );
}
