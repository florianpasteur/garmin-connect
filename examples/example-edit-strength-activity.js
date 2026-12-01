/**
 * Replace the exercise sets of a recorded strength training activity.
 *
 *   node examples/example-edit-strength-activity.js                      list recent strength activities
 *   node examples/example-edit-strength-activity.js <activityId>         preview, nothing is written
 *   node examples/example-edit-strength-activity.js <activityId> --apply write the sets
 *
 * Writing replaces ALL the sets of the activity, including those recorded by
 * your watch. The previous sets are saved to a JSON file first.
 *
 * The library has no method for this write yet, so the script calls the
 * endpoint with `put`. Garmin does not document it: check the result in Garmin
 * Connect after the first run.
 */
const fs = require('fs');
const { DateTime } = require('luxon');
const { GarminConnect, EXERCISES_BY_CATEGORY } = require('../dist/index');

// Edit the reps and weights to match what you did. One entry per set. For the
// weighted push-ups and pull-ups, `kg` is the added weight only. Use `null` for
// a bodyweight set.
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
        // Weight as you want it shown in Garmin Connect, here per dumbbell
        sets: sets([8, 8, 8], [12, 12, 12])
    }
];

const SET_SECONDS = 40;
const REST_SECONDS = 90;

/**
 * Builds the `exerciseSets` array, alternating active and rest sets. The sets
 * are spread from the start of the activity and shortened if they would not fit
 * in its duration.
 */
function buildExerciseSets(exercises, startTimeGMT, activitySeconds) {
    const completed = exercises.flatMap(({ category, name, sets }) => {
        if (!EXERCISES_BY_CATEGORY[category]?.[name]) {
            throw new Error(`Unknown exercise: ${category} / ${name}`);
        }
        return sets.map((set) => ({ category, name, ...set }));
    });

    const planned = completed.length * (SET_SECONDS + REST_SECONDS);
    const scale = Math.min(1, activitySeconds / planned);
    let time = DateTime.fromISO(startTimeGMT, { zone: 'utc' });
    if (!time.isValid) {
        throw new Error('Invalid activity start time: ' + startTimeGMT);
    }

    const exerciseSets = [];
    const add = (seconds, set) => {
        const duration = Math.round(seconds * scale);
        exerciseSets.push({
            ...set,
            duration,
            startTime: time.toFormat("yyyy-MM-dd'T'HH:mm:ss.S"),
            wktStepIndex: null,
            messageIndex: exerciseSets.length
        });
        time = time.plus({ seconds: duration });
    };

    completed.forEach(({ category, name, reps, kg }, index) => {
        add(SET_SECONDS, {
            setType: 'ACTIVE',
            exercises: [{ category, name, probability: 100 }],
            repetitionCount: reps,
            // Garmin stores weights in grams
            weight: kg === null ? null : Math.round(kg * 1000)
        });
        if (index < completed.length - 1) {
            add(REST_SECONDS, {
                setType: 'REST',
                exercises: [],
                repetitionCount: null,
                weight: null
            });
        }
    });

    return exerciseSets;
}

function printSets(exerciseSets) {
    console.table(
        exerciseSets
            .filter((set) => set.setType === 'ACTIVE')
            .map((set) => ({
                exercise:
                    set.exercises?.[0]?.name ?? set.exercises?.[0]?.category,
                reps: set.repetitionCount,
                kg: set.weight > 0 ? set.weight / 1000 : 'bodyweight',
                start: set.startTime
            }))
    );
}

(async function () {
    const GARMIN_USERNAME = process.env.GARMIN_USERNAME;
    const GARMIN_PASSWORD = process.env.GARMIN_PASSWORD;

    if (!GARMIN_USERNAME || !GARMIN_PASSWORD) {
        throw new Error(
            'GARMIN_USERNAME and GARMIN_PASSWORD must be set in the environment variables'
        );
    }

    const args = process.argv.slice(2);
    const apply = args.includes('--apply');
    const activityId = Number(args.find((arg) => /^\d+$/.test(arg)));

    const GCClient = new GarminConnect({
        username: GARMIN_USERNAME,
        password: GARMIN_PASSWORD
    });
    await GCClient.login();

    if (!activityId) {
        const activities = await GCClient.searchActivities({
            activityType: 'fitness_equipment',
            subActivityType: 'strength_training',
            limit: 10
        });
        console.table(
            activities.map(({ activityId, activityName, startTimeLocal }) => ({
                activityId,
                activityName,
                startTimeLocal
            }))
        );
        console.log('Run the script again with one of these activity IDs.');
        return;
    }

    const activity = await GCClient.getActivity({ activityId });
    const type = activity.activityTypeDTO?.typeKey;
    if (type !== 'strength_training') {
        throw new Error(
            `Activity ${activityId} is "${type}", not a strength training`
        );
    }

    const current = await GCClient.getActivityExerciseSets(activityId);
    const exerciseSets = buildExerciseSets(
        COMPLETED_EXERCISES,
        activity.summaryDTO.startTimeGMT,
        activity.summaryDTO.duration
    );

    console.log(`"${activity.activityName}" will get these sets:`);
    printSets(exerciseSets);
    console.log(
        `It currently has ${current.exerciseSets?.length ?? 0} sets ` +
            '(active and rest), all of which will be replaced.'
    );

    if (!apply) {
        console.log('Preview only. Add --apply to write the sets.');
        return;
    }

    // `wx` keeps the backup of a first run from being overwritten by a second
    const backup = `exercise-sets-${activityId}-${Date.now()}.json`;
    fs.writeFileSync(backup, JSON.stringify(current, null, 4), { flag: 'wx' });
    console.log('Previous sets saved to ' + backup);

    await GCClient.put(
        `${GCClient.url.ACTIVITY_BY_ID(activityId)}/exerciseSets`,
        { activityId, exerciseSets }
    );

    const saved = await GCClient.getActivityExerciseSets(activityId);
    console.log('Sets now stored by Garmin Connect:');
    printSets(saved.exerciseSets ?? []);
})().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
