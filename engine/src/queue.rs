//! Bucket queue over discrete time. First in, first out within a bucket, which keeps queues of waiting trains in order.

use crate::graph::NO_NODE;

pub struct BucketQueue {
    head: Vec<u32>,
    tail: Vec<u32>,
    next: Vec<u32>,
    now: usize,
    len: usize,
}

impl BucketQueue {
    pub fn new(nodes: usize) -> Self {
        Self { head: Vec::new(), tail: Vec::new(), next: vec![NO_NODE; nodes], now: 0, len: 0 }
    }

    /// Empty the queue and start at `now`.
    pub fn reset(&mut self, now: i32) {
        self.head.fill(NO_NODE);
        self.tail.fill(NO_NODE);
        self.now = now.max(0) as usize;
        self.len = 0;
    }

    /// Times in the past are served immediately.
    pub fn push(&mut self, node: u32, time: i32) {
        let bucket = (time.max(0) as usize).max(self.now);
        if bucket >= self.head.len() {
            self.head.resize(bucket + 512, NO_NODE);
            self.tail.resize(bucket + 512, NO_NODE);
        }
        self.next[node as usize] = NO_NODE;
        if self.head[bucket] == NO_NODE {
            self.head[bucket] = node;
        } else {
            self.next[self.tail[bucket] as usize] = node;
        }
        self.tail[bucket] = node;
        self.len += 1;
    }

    pub fn pop(&mut self) -> Option<(u32, i32)> {
        if self.len == 0 {
            return None;
        }
        while self.head[self.now] == NO_NODE {
            self.now += 1;
        }
        let node = self.head[self.now];
        self.head[self.now] = self.next[node as usize];
        self.len -= 1;
        Some((node, self.now as i32))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pops_by_time_then_by_arrival() {
        let mut q = BucketQueue::new(5);
        q.reset(0);
        for (node, time) in [(0, 900), (1, 5), (2, 900), (3, 5), (4, -3)] {
            q.push(node, time);
        }
        let order: Vec<_> = std::iter::from_fn(|| q.pop()).collect();
        assert_eq!(order, [(4, 0), (1, 5), (3, 5), (0, 900), (2, 900)]);
    }

    #[test]
    fn late_push_is_served_now_and_reset_forgets() {
        let mut q = BucketQueue::new(3);
        q.reset(0);
        q.push(0, 10);
        q.pop();
        q.push(1, 4);
        assert_eq!(q.pop(), Some((1, 10)));
        q.push(2, 50);
        q.reset(7);
        assert_eq!(q.pop(), None);
        q.push(2, 0);
        assert_eq!(q.pop(), Some((2, 7)));
    }
}
