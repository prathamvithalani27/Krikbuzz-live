export const predictionBuckets = Object.freeze(["0-5", "6-10", "11+"]);

export function bucketForRuns(runs) {
    if (runs <= 5) return "0-5";
    if (runs <= 10) return "6-10";
    return "11+";
}

export function scorePrediction(predicted, actual) {
    const predictedIndex = predictionBuckets.indexOf(predicted);
    const actualIndex = predictionBuckets.indexOf(actual);
    if (predictedIndex === -1 || actualIndex === -1) {
        throw new RangeError("Invalid prediction bucket");
    }

    const distance = Math.abs(predictedIndex - actualIndex);
    return [10, 3, 0][distance];
}
