export const practice = [
  {
    speaker: 'interviewer',
    time: '00:07',
    text: 'Walk me through the kind of projects you’ve worked on recently.',
    answer: 'My most recent project was [name the project]. The team needed to [state the problem], and I owned [your scope]. I chose [key decision] because [constraint or tradeoff]. We measured the result by [actual outcome].',
    cues: ['Pick one specific project', 'Say what you personally owned', 'Use a result you can verify'],
  },
  {
    speaker: 'candidate',
    time: '00:24',
    text: 'I’ve worked on backend services where several teams depend on the same delivery dates.',
  },
  {
    speaker: 'interviewer',
    time: '00:39',
    text: 'How do you handle conflicting priorities from different teams?',
    answer: 'I start by making the tradeoff explicit. I ask each team what happens if their work slips, then check the deadlines and dependencies. That usually tells us which decision needs to happen first. I’ll recommend an order, explain what moves as a result, and make sure everyone knows when we’ll revisit it.',
    cues: ['Compare the cost of delay', 'Check deadlines and dependencies', 'Agree on the order and when to revisit it'],
  },
];

export const chaloPractice = [
  {
    text: 'How would you design live bus tracking on Android with an unreliable network?',
    answer: 'I’d show the route and last known position immediately, with a clear freshness label. The repository would write accepted updates to Room, and the ViewModel would expose that data to the map. I’d accept only newer updates for each bus. When the screen is visible, I’d subscribe to position updates. After a reconnect, I’d refresh the snapshot. I’d measure how old positions are when riders see them.',
    cues: ['Room owns the screen data', 'Use a server version per bus', 'Measure position age at render time'],
  },
  {
    text: 'How do you stop two asteroids from colliding in the wrong order?',
    answer: 'I scan from left to right and keep the surviving prefix in a stack. A collision is possible only when the top moves right and the next asteroid moves left. I remove smaller survivors until the new asteroid dies or the collisions stop. Equal sizes destroy both. Each asteroid enters and leaves the stack at most once, so time and extra space are both O(n).',
    cues: ['Only a positive top meets a negative current value', 'Equal sizes remove both', 'Use Long for magnitude if Int.MIN_VALUE is allowed'],
  },
  {
    text: 'How do you measure nine minutes with four-minute and seven-minute timers?',
    answer: 'I start both timers together. At minute four, I turn the four-minute timer over. At minute seven, I turn the seven-minute timer over. The four-minute timer ends again at minute eight. I turn over the seven-minute timer at that moment. One minute of sand has moved since minute seven, so it runs out at minute nine.',
    cues: ['Start both at minute zero', 'Use minute eight as the last signal', 'One minute of sand remains after the flip'],
  },
  {
    text: 'How do you find the shortest segment length that turns off every bulb in at most K moves?',
    answer: 'If a move can cover already-off bulbs, I can check a length by covering the leftmost lit bulb and reaching as far right as possible. Then I repeat from the next uncovered lit bulb. This uses the fewest moves for that length. A longer length can cover every shorter segment, so I binary search for the first feasible length. The check is O(n), for O(n log n) total time.',
    cues: ['Confirm that moves can overlap', 'At the right edge, start at min(index, n − length)', 'Ask what to return for K = 0 or no lit bulbs'],
  },
  {
    text: 'What is the difference between a coroutine and a thread on Android?',
    answer: 'A thread executes work. A coroutine is a unit of work that can pause and resume without holding a thread while it waits. The dispatcher decides where it runs. I update the UI on Main, use IO for blocking I/O, and use Default for CPU-heavy work. A suspend function alone does not move work off Main. I also keep it in a scope that cancels it when its owner goes away.',
    cues: ['Suspend does not mean background', 'Name who owns cancellation', 'A blocking call still blocks its thread'],
  },
  {
    text: 'Would you use MVVM or MVI for a bus route screen?',
    answer: 'I’d start with a ViewModel that exposes one immutable UI state from the repository. The screen renders that state and sends actions back to the ViewModel. This is enough when the screen has a few clear transitions. If several events can change the same state in complex ways, I’d add an explicit reducer. I’d test the state transitions with a fake repository.',
    cues: ['One state owner', 'Actions in and state out', 'Add a reducer when transitions need it'],
  },
  {
    text: 'How would you handle ticket purchase retries after a connection drop?',
    answer: 'I’d give each purchase intent a stable request ID and keep that ID across retries. The server would use it to return the original outcome rather than create a second purchase. After a timeout, the app shows the purchase as pending and asks for its status. It shows a valid ticket only after confirmation. That handles the case where the payment succeeded but the response never arrived.',
    cues: ['Stable ID for the same purchase intent', 'Timeout does not tell you whether the payment succeeded', 'Reconcile before showing a valid ticket'],
  },
  {
    text: 'How would you debug a bus map that stutters when positions update?',
    answer: 'I’d reproduce the stutter and record a frame trace. That tells me whether the main thread is busy with marker updates, parsing, or something else. If position updates cause the work, I’d keep only the latest position per bus and update only the markers that changed. Then I’d rerun the same route and compare slow frames before and after the change.',
    cues: ['Measure first with a frame trace', 'Coalesce position updates by bus ID', 'Compare the same scenario before and after'],
  },
];
