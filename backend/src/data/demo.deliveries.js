
const inningsData = [
    {
        innings: 1,
        batters: ["Batter A", "Batter B", "Batter C"],
        bowlers: ["Bowler B", "Bowler C"],
        overs: [
            [4, "wide", 0, 1, 0, 6, 1],
            [0, "wicket", 2, 1, 4, 0]
        ]
    },
    {
        innings: 2,
        batters: ["Batter D", "Batter E", "Batter F"],
        bowlers: ["Bowler A", "Bowler D"],
        overs: [
            [1, 0, 4, 0, "wide", 1, 0],
            [0, 2, "wicket", 1, 4, 0]
        ]
    }
];

export const demoDeliveries = inningsData.flatMap(data => {
    let striker = data.batters[0];
    let nonStriker = data.batters[1];
    let nextBatter = 2;

    return data.overs.flatMap((over, overNumber) => {
        let legalBalls = 0;

        const deliveries = over.map(outcome => {
            const isWide = outcome === "wide";
            const isWicket = outcome === "wicket";
            const runs = typeof outcome === "number" ? outcome : 0;

            const delivery = {
                innings: data.innings,
                over_number: overNumber,
                ball_in_over: legalBalls + 1,
                batter: striker,
                bowler: data.bowlers[overNumber],
                runs_batter: runs,
                runs_extras: isWide ? 1 : 0,
                extra_type: isWide ? "wide" : null,
                is_legal: !isWide,
                is_wicket: isWicket,
                wicket_type: isWicket ? "bowled" : null,
                dismissed_player: isWicket ? striker : null
            };

            if (!isWide) legalBalls++;

            if (isWicket) {
                striker = data.batters[nextBatter++];
            } else if (runs % 2 !== 0) {
                [striker, nonStriker] = [nonStriker, striker];
            }

            return delivery;
        });

        [striker, nonStriker] = [nonStriker, striker];

        return deliveries;
    });
});