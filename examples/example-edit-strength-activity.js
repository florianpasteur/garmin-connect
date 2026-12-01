const { DateTime } = require('luxon');
const { GarminConnect } = require('../dist/index');

// The ID is the number at the end of the activity URL in Garmin Connect
const ACTIVITY_ID = 123456789;

// One entry per set. `kg` is the added weight for the weighted push-ups and
// pull-ups, and the weight of one dumbbell for the overhead press.
const sets = (reps, kg) => reps.map((r, i) => ({ reps: r, kg: kg[i] }));

const COMPLETED_EXERCISES = [
    {
        category: 'DEADLIFT',
        name: 'BARBELL_DEADLIFT',
        sets: sets([12, 10, 8], [60, 70, 80])
    },
    {
        category: 'SQUAT',
        name: 'BARBELL_BACK_SQUAT',
        sets: sets([12, 10, 8], [65, 70, 75])
    },
    {
        category: 'BENCH_PRESS',
        name: 'BARBELL_BENCH_PRESS',
        sets: sets([12, 10, 8], [40, 45, 50])
    },
    {
        category: 'ROW',
        name: 'BARBELL_ROW',
        sets: sets([12, 10, 8], [50, 55, 60])
    },
    {
        category: 'PUSH_UP',
        name: 'WEIGHTED_PUSH_UP',
        sets: sets([8, 8, 8], [15, 15, 15])
    },
    {
        category: 'HIP_RAISE',
        name: 'BARBELL_HIP_THRUST_WITH_BENCH',
        sets: sets([12, 10, 8], [60, 70, 80])
    },
    {
        category: 'PULL_UP',
        name: 'WEIGHTED_PULL_UP',
        sets: sets([5, 5, 5], [0, 0, 0])
    },
    {
        category: 'SHOULDER_PRESS',
        name: 'OVERHEAD_DUMBBELL_PRESS',
        sets: sets([8, 8, 8], [12, 12, 12])
    }
];

(async function () {
    const GARMIN_USERNAME = process.env.GARMIN_USERNAME;
    const GARMIN_PASSWORD = process.env.GARMIN_PASSWORD;

    if (!GARMIN_USERNAME || !GARMIN_PASSWORD) {
        throw new Error(
            'GARMIN_USERNAME and GARMIN_PASSWORD must be set in the environment variables'
        );
    }

    const GCClient = new GarminConnect({
        username: GARMIN_USERNAME,
        password: GARMIN_PASSWORD
    });
    await GCClient.login();

    const activity = await GCClient.getActivity({ activityId: ACTIVITY_ID });
    const start = DateTime.fromISO(activity.summaryDTO.startTimeGMT, {
        zone: 'utc'
    });

    const completed = COMPLETED_EXERCISES.flatMap(({ sets, ...exercise }) =>
        sets.map((set) => ({ ...exercise, ...set }))
    );
    // The workout time is shared evenly between the sets, ignoring rest time.
    // Offsets are whole seconds, so two sets may differ by one second.
    const offset = (index) =>
        Math.floor((index * activity.summaryDTO.duration) / completed.length);

    const exerciseSets = completed.map(
        ({ category, name, reps, kg }, index) => ({
            setType: 'ACTIVE',
            exercises: [{ category, name, probability: 100 }],
            repetitionCount: reps,
            weight: kg * 1000, // grams
            duration: offset(index + 1) - offset(index),
            startTime: start
                .plus({ seconds: offset(index) })
                .toFormat("yyyy-MM-dd'T'HH:mm:ss.S"),
            wktStepIndex: null,
            messageIndex: index
        })
    );

    // Keep this output if you may want the previous sets back
    const previous = await GCClient.getActivityExerciseSets(ACTIVITY_ID);
    console.log('Previous sets:', JSON.stringify(previous));

    // Replaces ALL the sets of the activity. The library has no method for it.
    await GCClient.put(
        `${GCClient.url.ACTIVITY_BY_ID(ACTIVITY_ID)}/exerciseSets`,
        { activityId: ACTIVITY_ID, exerciseSets }
    );
    console.log(`Saved ${exerciseSets.length} sets`);
})().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
